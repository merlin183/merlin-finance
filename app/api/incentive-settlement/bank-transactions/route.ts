import {z} from 'zod';
import {authenticated} from '@/lib/supabase/server';
import {clobeConfig} from '@/lib/clobe/auth';
import {getClobeAccessToken} from '@/lib/clobe/connection';
import {clobeImportStore} from '@/lib/clobe/import-store';
import {IncentiveBankError, incentiveBankTransactionsHandler, signIncentiveBankEvidence, type IncentiveBankMapping} from '@/lib/clobe/incentive-bank-source';
import {createClobeReadSession} from '@/lib/clobe/mcp';
import {recognizedInsuranceAdvanceMonths} from '@/lib/finance/incentive-bank-review';
import {incentivePeriodSchema} from '@/lib/finance/incentive-settlement';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const authorizedBook = z.object({
  businessName: z.string().min(1).max(200),
  periods: z.array(incentivePeriodSchema).max(100),
});

const accountList = z.array(z.object({id: z.string().uuid(), name: z.string().min(1)})).max(200);
const settingsList = z.object({mappings:z.array(z.object({
  account_id:z.string().uuid(),
  company_id:z.string().min(1).max(200),
  external_account_id:z.string().min(1).max(200),
})).max(100)});

export const POST = incentiveBankTransactionsHandler({
  getOrigin: () => clobeConfig().origin,
  async authorize(periodId, signal) {
    const {db, user, ownerId} = await authenticated();
    const {data, error} = await db.rpc('fd_incentive_settlement_read').abortSignal(signal);
    if (error?.message.includes('INCENTIVE_ACCESS_REQUIRED')) {
      throw new IncentiveBankError(403, '인센티브 정산은 지정된 관리자만 볼 수 있습니다.');
    }
    const book = authorizedBook.safeParse(data);
    if (error || !book.success) throw new IncentiveBankError(503, '저장된 정산 자료를 확인할 수 없습니다.');
    const periods = book.data.periods.filter(period => period.id === periodId);
    if (periods.length !== 1) throw new IncentiveBankError(400, '등록된 정산 기간을 선택해주세요.');
    const {from, to} = periods[0];
    const months = recognizedInsuranceAdvanceMonths(book.data.periods);
    const business = await db.from('fd_businesses').select('id')
      .eq('owner_id', ownerId).eq('name', book.data.businessName).limit(2).abortSignal(signal);
    if (business.error || business.data?.length !== 1) {
      throw new IncentiveBankError(503, '정산 대상 사업자의 연결을 확인해주세요.');
    }
    const [accounts, settings] = await Promise.all([
      db.from('fd_accounts').select('id,name').eq('owner_id', ownerId)
        .eq('business_id', business.data[0].id).order('id').limit(201).abortSignal(signal),
      clobeImportStore(db,user.id,ownerId).rpc('settings',{}),
    ]);
    const parsedAccounts = accountList.safeParse(accounts.data);
    const parsedSettings = settingsList.safeParse(settings);
    if (accounts.error || !parsedAccounts.success || !parsedSettings.success) {
      throw new IncentiveBankError(503, '저장된 Clobe 통장 연결을 확인할 수 없습니다.');
    }

    const mappings: IncentiveBankMapping[] = [];
    const sourceAccounts = new Set<string>();
    for (const account of parsedAccounts.data) {
      const linked = parsedSettings.data.mappings.filter(item => item.account_id === account.id);
      if (linked.length > 1) throw new IncentiveBankError(503, '정산 대상 통장의 연결이 겹칩니다.');
      if (linked.length === 0) continue;
      const {company_id:companyId, external_account_id:externalAccount} = linked[0];
      const bankAccountId = Number(externalAccount);
      if (!/^[1-9]\d{0,15}$/.test(externalAccount) || !Number.isSafeInteger(bankAccountId)) continue;
      const sourceKey = JSON.stringify([companyId, bankAccountId]);
      if (sourceAccounts.has(sourceKey)) throw new IncentiveBankError(503, '정산 대상 통장의 연결이 겹칩니다.');
      sourceAccounts.add(sourceKey);
      mappings.push({accountId:account.id, account:account.name.trim().slice(0,100) || '은행 통장', companyId, bankAccountId});
    }
    return {
      from, to, mappings, unmapped:mappings.length < parsedAccounts.data.length,
      insuranceCoverage: months.size ? {
        months,
        sign: (signedPeriodId, evidence) => signIncentiveBankEvidence({
          ownerId,userId:user.id,periodId:signedPeriodId,
        },evidence),
      } : undefined,
      openSession: async signal => createClobeReadSession(await getClobeAccessToken(db,ownerId),{signal}),
    };
  },
});
