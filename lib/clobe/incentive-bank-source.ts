import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import type {IncentiveBankEvidence, IncentiveBankRow, IncentiveBankSnapshot} from '../finance/incentive-bank-review';
import {signClobeImport} from './import-security';
import {ClobeReadError, type ClobeReadSession} from './mcp';
import {clobeReadApiError, parseClobeTransactionPage, readClobeAccounts, validClobeDate} from './read';
import type {ClobeScrapingStatus, ClobeTransactionsRequest} from './types';

export type IncentiveBankMapping = {
  accountId: string;
  account: string;
  companyId: string;
  bankAccountId: number;
};

type AuthorizedScope = {
  from: string;
  to: string;
  mappings: IncentiveBankMapping[];
  unmapped: boolean;
  insuranceCoverage?: {
    months: ReadonlySet<string>;
    sign: (periodId:string, evidence:UnsignedBankEvidence)=>string;
  };
  openSession: (signal: AbortSignal) => Promise<ClobeReadSession>;
};

type Dependencies = {
  getOrigin: () => string;
  authorize: (periodId: string, signal: AbortSignal) => Promise<AuthorizedScope>;
  now?: () => number;
};

export class IncentiveBankError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const requestSchema = z.object({periodId: z.string().trim().min(1).max(80)}).strict();
const headers = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
const maxRequestBytes = 1024;
const maxResponseBytes = 3 * 1024 * 1024;
const pageSize = 100;
const maxPages = 100;
const maxRows = 10000;
const queryTimeout = 43000;
const evidenceLifetimeMs = 2 * 60 * 60 * 1000;
type UnsignedBankEvidence = Omit<IncentiveBankEvidence,'signature'>;
type BankEvidenceScope = {ownerId:string;userId:string;periodId:string};
type BankSigningKey = Parameters<typeof signClobeImport>[4];

/** The two joined values are the original provider name and debit detail. */
export function clobeInsuranceCoverageMonth(row: Pick<IncentiveBankRow,'direction'|'description'>):string|undefined {
  if (row.direction !== 'out') return undefined;
  const match = /^국민건강보험공단\s*·\s*(?:국민건강|국민연금|고용보험|산재보험)(\d{2})(0[1-9]|1[0-2])$/.exec(row.description.normalize('NFKC').trim());
  return match ? `20${match[1]}-${match[2]}` : undefined;
}

export function signIncentiveBankEvidence(scope: BankEvidenceScope, evidence: UnsignedBankEvidence, key?:BankSigningKey):string {
  const payload = JSON.stringify([scope.periodId, evidence.id, evidence.insuranceMonth ?? null, evidence.fetchedAt]);
  return signClobeImport('incentive-bank-evidence-v1', payload, scope.userId, scope.ownerId, key);
}

export function verifyIncentiveBankEvidence(scope: BankEvidenceScope, evidence: IncentiveBankEvidence, now = Date.now(), key?:BankSigningKey):boolean {
  const age = now - Date.parse(evidence.fetchedAt);
  if (!Number.isFinite(age) || age < 0 || age > evidenceLifetimeMs || !/^[a-f0-9]{64}$/.test(evidence.signature)) return false;
  const provided = Buffer.from(evidence.signature,'hex');
  const expected = Buffer.from(signIncentiveBankEvidence(scope,evidence,key),'hex');
  return timingSafeEqual(provided,expected);
}

async function readPeriodId(request: Request) {
  const mime = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (mime !== 'application/json' || Number(request.headers.get('content-length')) > maxRequestBytes || !request.body) {
    throw new ClobeReadError('invalid_request');
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxRequestBytes) {
        await reader.cancel();
        throw new ClobeReadError('invalid_request');
      }
      chunks.push(value);
    }
    return requestSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8'))).periodId;
  } catch {
    throw new ClobeReadError('invalid_request');
  } finally {
    reader.releaseLock();
  }
}

function assertActive(signal: AbortSignal) {
  if (signal.aborted) throw new ClobeReadError('timeout');
}

function boundedSession(session: ClobeReadSession, signal: AbortSignal): ClobeReadSession {
  return {
    close: () => session.close(),
    async call(tool, input, options) {
      const callSignal = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
      assertActive(callSignal);
      const result = await session.call(tool, input, {signal:callSignal});
      assertActive(callSignal);
      return result;
    },
  };
}

async function readAccount(
  session: ClobeReadSession,
  mapping: IncentiveBankMapping,
  range: {from: string; to: string},
  scraping: ClobeScrapingStatus,
  signal: AbortSignal,
  now: () => number,
  evidenceFor: (row:IncentiveBankRow)=>Partial<IncentiveBankRow>,
) {
  const rows: IncentiveBankRow[] = [];
  const seenIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let total: number | null | undefined;
  let bytes = 0;

  for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
    assertActive(signal);
    const request: ClobeTransactionsRequest = {
      companyId: mapping.companyId, bankAccountId: mapping.bankAccountId,
      startDate: range.from, endDate: range.to, size: pageSize, ...(cursor ? {cursor} : {}),
    };
    const raw = await session.call('get_labeled_transactions', {
      companyId: request.companyId, accountId: request.bankAccountId,
      startDate: request.startDate, endDate: request.endDate, size: pageSize, ...(cursor ? {cursor} : {}),
    }, {signal});
    const page = parseClobeTransactionPage(raw, request, 'KRW', scraping, now);
    if (total === undefined) total = page.totalElements;
    if (total !== page.totalElements || (total !== null && total > maxRows)) {
      throw new ClobeReadError('invalid_response');
    }
    for (const row of page.rows) {
      if (seenIds.has(row.id) || !Number.isSafeInteger(row.amount) || row.amount <= 0) {
        throw new ClobeReadError('invalid_response');
      }
      seenIds.add(row.id);
      const previewRow: IncentiveBankRow = {
        id: `clobe-bank:${mapping.accountId}:${row.id}`,
        date: row.date, time: row.time, account: mapping.account,
        description: row.description, direction: row.direction, amount: row.amount, category: row.category,
      };
      const verifiedRow = {...previewRow,...evidenceFor(previewRow)};
      bytes += Buffer.byteLength(JSON.stringify(verifiedRow)) + 1;
      if (bytes > maxResponseBytes || rows.length >= maxRows || (total !== null && seenIds.size > total)) {
        throw new ClobeReadError('invalid_response');
      }
      rows.push(verifiedRow);
    }
    if (!page.hasNext) {
      if (total !== null && seenIds.size !== total) throw new ClobeReadError('invalid_response');
      return {rows, bytes, countVerified:total !== null};
    }
    if (!page.nextCursor || seenCursors.has(page.nextCursor)) throw new ClobeReadError('invalid_response');
    seenCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw new ClobeReadError('invalid_response');
}

async function readIncentiveBankPreview(
  session: ClobeReadSession,
  periodId: string,
  scope: Pick<AuthorizedScope, 'from' | 'to' | 'mappings' | 'unmapped' | 'insuranceCoverage'>,
  signal: AbortSignal,
  now: () => number = Date.now,
): Promise<IncentiveBankSnapshot> {
  const {from, to, mappings, unmapped, insuranceCoverage} = scope;
  const fetchedAt = new Date(now()).toISOString();
  function evidenceFor(row:IncentiveBankRow):Partial<IncentiveBankRow> {
    const insuranceMonth = clobeInsuranceCoverageMonth(row);
    const covered = insuranceMonth && insuranceCoverage?.months.has(insuranceMonth);
    const proof = insuranceCoverage?.sign(periodId,{id:row.id,insuranceMonth,fetchedAt});
    return {
      ...(insuranceMonth ? {insuranceMonth} : {}),
      ...(covered ? {coveredInsuranceMonth:insuranceMonth} : {}),
      ...(proof ? {proof} : {}),
    };
  }
  const warnings: string[] = [];
  const rows: IncentiveBankRow[] = [];
  if (unmapped) warnings.push('Clobe에 연결되지 않은 통장이 있습니다. 거래 업로드에서 계좌 연결을 확인해주세요.');
  const companyIds = new Set(mappings.map(mapping => mapping.companyId));
  const source = await readClobeAccounts(session, now, companyIds);
  assertActive(signal);
  let bytes = 0;
  for (let index = 0; index < mappings.length; index += 2) {
    const batch = await Promise.all(mappings.slice(index, index + 2).map(async mapping => {
      const company = source.companies.find(item => item.id === mapping.companyId);
      const account = company?.accounts.find(item => item.id === mapping.bankAccountId);
      if (!company || company.error || !account) {
        return {warnings:[`${mapping.account}: Clobe 연결을 확인할 수 없습니다.`]};
      }
      if (account.currency !== 'KRW') {
        return {warnings:[`${mapping.account}: 외화 통장은 거래의 원화 금액을 확인할 수 없습니다.`]};
      }
      try {
        const preview = await readAccount(session, mapping, {from, to}, company.scraping, signal, now, evidenceFor);
        const collected = company.scraping.lastCollectedAt?.slice(0, 10);
        const current = company.scraping.status === 'SUCCESS' && !company.scraping.error && collected && collected >= to;
        return {...preview, warnings:[
          ...(!current ? [`${mapping.account}: 확인된 Clobe 은행 자료를 표시합니다. 최신 수집 상태를 확인해주세요.`] : []),
          ...(!preview.countVerified ? [`${mapping.account}: Clobe에서 전체 거래 건수를 제공하지 않았습니다.`] : []),
        ]};
      } catch (error) {
        const reason = error instanceof ClobeReadError && error.code === 'timeout'
          ? '거래 조회 시간이 초과되었습니다.'
          : '은행 거래 전체 페이지를 확인할 수 없습니다.';
        return {warnings:[`${mapping.account}: ${reason}`]};
      }
    }));
    for (const result of batch) {
      warnings.push(...result.warnings);
      if (!('rows' in result)) continue;
      if (bytes + result.bytes > maxResponseBytes || rows.length + result.rows.length > maxRows) {
        warnings.push('거래 자료가 응답 크기 한도를 초과해 일부 통장을 표시할 수 없습니다.');
        continue;
      }
      bytes += result.bytes;
      rows.push(...result.rows);
    }
  }
  rows.sort((a,b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || a.id.localeCompare(b.id));
  return {periodId, from, to, fetchedAt, rows, complete:warnings.length === 0, warnings:[...new Set(warnings)]};
}

export function incentiveBankTransactionsHandler(dependencies: Dependencies) {
  const now = dependencies.now ?? Date.now;
  return async(request: Request) => {
    let session: ClobeReadSession | undefined;
    try {
      if (request.headers.get('origin') !== dependencies.getOrigin()) throw new ClobeReadError('forbidden');
      const periodId = await readPeriodId(request);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(queryTimeout)]);
      const scope = await dependencies.authorize(periodId, signal);
      const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(now()));
      if (!validClobeDate(scope.from) || !validClobeDate(scope.to) || scope.from > scope.to) throw new IncentiveBankError(503,'저장된 정산 기간을 확인해주세요.');
      if (scope.from > today) throw new IncentiveBankError(400,'정산 시작일 이후의 은행 거래만 조회할 수 있습니다.');
      const range = {...scope, to:scope.to < today ? scope.to : today};
      if (!scope.mappings.length) {
        return Response.json({
          periodId, from:range.from, to:range.to, fetchedAt:new Date(now()).toISOString(),
          rows:[], complete:false, warnings:['이 사업자에 연결된 Clobe 원화 통장이 없습니다. 거래 업로드에서 계좌 연결을 확인해주세요.'],
        } satisfies IncentiveBankSnapshot, {headers});
      }
      assertActive(signal);
      session = boundedSession(await scope.openSession(signal), signal);
      return Response.json(await readIncentiveBankPreview(session, periodId, range, signal, now), {headers});
    } catch (error) {
      if (error instanceof IncentiveBankError) return Response.json({error:error.message}, {status:error.status, headers});
      return clobeReadApiError(error);
    } finally {
      await session?.close().catch(() => {});
    }
  };
}
