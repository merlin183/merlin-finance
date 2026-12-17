import {z} from 'zod';
import {assertSameOrigin, authenticated} from '@/lib/supabase/server';
import {incentivePeriodSchema, incentiveRowSchema} from '@/lib/finance/incentive-settlement';
import {attachIncentiveBreakdowns} from '@/lib/finance/incentive-breakdown-source';
import {validateIncentiveBankSave} from '@/lib/finance/incentive-bank-review';
import {verifyIncentiveBankEvidence} from '@/lib/clobe/incentive-bank-source';

const headers = {'Cache-Control': 'private, no-store'};
const requestLimit = 256 * 1024;
const reportedBook = z.object({
  version: z.number().int().positive(),
  businessName: z.string().min(1),
  periods: z.array(incentivePeriodSchema).max(100),
});
const saveRequest = z.object({
  version: z.number().int().positive().max(2147483647),
  periodId: z.string().min(1).max(80),
  rows: z.array(incentiveRowSchema).max(366),
  bankEvidence: z.object({
    id: z.string().min(1).max(80),
    insuranceMonth: z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/).optional(),
    fetchedAt: z.string().datetime({precision:3}),
    signature: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict().optional(),
}).strict();

function failure(message: string, status: number) {
  return Response.json({error: message}, {status, headers});
}

function databaseFailure(error: {message: string; code?: string}) {
  if (error.message.includes('INCENTIVE_ACCESS_REQUIRED')) {
    return failure('인센티브 정산은 지정된 관리자만 볼 수 있습니다.', 403);
  }
  if (error.message.includes('INCENTIVE_STALE')) {
    return failure('다른 곳에서 정산 자료를 수정했습니다. 최신 자료를 확인한 후 다시 저장하세요.', 409);
  }
  if (error.message.includes('INCENTIVE_INVALID_ROWS')) {
    return failure('정산 기간, 근거와 금액을 확인하세요. 기간이 겹치거나 미래 날짜가 포함되면 저장할 수 없습니다.', 400);
  }
  return failure('인센티브 정산 자료를 불러오거나 저장하지 못했습니다.', 503);
}

function unexpected(error: unknown) {
  if (error instanceof Error && error.message === 'UNAUTHORIZED') return failure('로그인이 필요합니다.', 401);
  if (error instanceof Error && error.message === 'ADMIN_REQUIRED') return failure('관리자 권한이 필요합니다.', 403);
  return failure('인센티브 정산 자료를 처리하지 못했습니다.', 503);
}

function report(data: unknown, ownerId: string) {
  const parsed = reportedBook.safeParse(data);
  if (!parsed.success) return failure('저장된 정산 자료의 형식을 확인해 주세요.', 503);
  const book = attachIncentiveBreakdowns(parsed.data, ownerId, process.env.FINANCE_INCENTIVE_MONTHLY_BREAKDOWNS);
  return Response.json(book, {headers});
}

async function readBoundedBody(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length')) > requestLimit) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return Buffer.concat(chunks, bytes).toString('utf8');
      bytes += value.byteLength;
      if (bytes > requestLimit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function GET() {
  try {
    const {db, ownerId} = await authenticated();
    const {data, error} = await db.rpc('fd_incentive_settlement_read');
    return error ? databaseFailure(error) : report(data, ownerId);
  } catch (error) {
    return unexpected(error);
  }
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
  } catch {
    return failure('허용되지 않은 요청입니다.', 403);
  }
  try {
    const {db, user, ownerId} = await authenticated();
    const {data: current, error: readError} = await db.rpc('fd_incentive_settlement_read');
    if (readError) return databaseFailure(readError);
    const book = reportedBook.safeParse(current);
    if (!book.success) return failure('저장된 정산 자료의 형식을 확인해 주세요.', 503);

    const body = await readBoundedBody(request);
    if (body === null) return failure('요청이 너무 큽니다.', 413);
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      return failure('저장할 정산 자료의 형식을 확인하세요.', 400);
    }
    const parsed = saveRequest.safeParse(raw);
    if (!parsed.success) return failure('정산 기간, 금액과 근거를 확인하세요.', 400);

    const {periodId, rows, version, bankEvidence} = parsed.data;
    if (version !== book.data.version) return databaseFailure({message: 'INCENTIVE_STALE'});
    const target = book.data.periods.find(period => period.id === periodId);
    if (!target || !incentivePeriodSchema.safeParse({...target, rows}).success) {
      return databaseFailure({message: 'INCENTIVE_INVALID_ROWS'});
    }
    try {
      validateIncentiveBankSave(book.data.periods, periodId, rows, bankEvidence, evidence=>{
        return verifyIncentiveBankEvidence({ownerId,userId:user.id,periodId},evidence);
      });
    } catch (error) {
      return failure(error instanceof Error ? error.message : '은행 정산 반영 정보를 확인해주세요.', 400);
    }
    const storedRows = rows.map(row => {
      const storedRow = {...row};
      delete storedRow.breakdown;
      return storedRow;
    });
    const {data, error} = await db.rpc('fd_incentive_settlement_save', {
      p_period_id: periodId, p_rows: storedRows, p_version: version,
    });
    return error ? databaseFailure(error) : report(data, ownerId);
  } catch (error) {
    return unexpected(error);
  }
}
