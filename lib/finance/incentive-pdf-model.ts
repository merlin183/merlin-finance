import type {IncentiveExactAmount, IncentiveSettlementResult} from './incentive-settlement';

export type IncentivePdfTarget = {mode: 'admin'} | {mode: 'individual'; personId: string};

type ReportBase = {
 businessName: string;
 period: Pick<IncentiveSettlementResult['period'], 'from' | 'to' | 'paymentDueDate'>;
 coverage: Pick<IncentiveSettlementResult['coverage'], 'hasData' | 'complete' | 'through' | 'missingRanges'> & {
  hasDrafts: boolean;
 };
};

export type IncentiveAdminPdfReport = ReportBase & {
 mode: 'admin';
 period: ReportBase['period'] & Pick<IncentiveSettlementResult['period'], 'label'>;
 coverage: ReportBase['coverage'] & Pick<
  IncentiveSettlementResult['coverage'],
  'reviewedThrough' | 'latestSourceDate' | 'coveredDays' | 'totalDays'
 >;
 basisBps: number;
 teamBps: number;
 totals: IncentiveSettlementResult['totals'];
 people: IncentiveSettlementResult['people'];
 rows: IncentiveSettlementResult['rows'];
};

export type IncentiveIndividualPdfReport = ReportBase & {
 mode: 'individual';
 person: {
  label: string;
  monthlySalary: number | null;
  personalBps: number;
  personalAmount: number | null;
  teamShareBps?: number;
  teamAmount: number | null;
  totalAmount: number | null;
 };
};

export type IncentivePdfReport = IncentiveAdminPdfReport | IncentiveIndividualPdfReport;

export function buildIncentivePdfReport({
 businessName, result, basisBps, teamBps, target,
}: {
 businessName: string;
 result: IncentiveSettlementResult;
 basisBps: number;
 teamBps: number;
 target: IncentivePdfTarget;
}): IncentivePdfReport {
 const base: ReportBase = {
  businessName,
  period: {from: result.period.from, to: result.period.to, paymentDueDate: result.period.paymentDueDate},
  coverage: {
   hasData: result.coverage.hasData,
   complete: result.coverage.complete,
   through: result.coverage.through,
   missingRanges: result.coverage.missingRanges.map(({from, to}) => ({from, to})),
   hasDrafts: result.coverage.draftRowIds.length > 0,
  },
 };
 if (target.mode === 'admin') {
  return {
   ...base,
   mode: 'admin',
   period: {...base.period, label: result.period.label},
   coverage: {
    ...base.coverage,
    reviewedThrough: result.coverage.reviewedThrough,
    latestSourceDate: result.coverage.latestSourceDate,
    coveredDays: result.coverage.coveredDays,
    totalDays: result.coverage.totalDays,
   },
   basisBps,
   teamBps,
   totals: result.totals,
   people: result.people,
   rows: result.rows,
  };
 }
 const person = result.people.find(entry => entry.id === target.personId);
 if (!person) throw new Error('정산 대상자를 확인해 주세요.');

 // Individual documents receive an explicit projection. Monthly notes,
 // source evidence, and combined awards can reveal another person's pay.
 return {
  ...base,
  mode: 'individual',
  person: {
   label: person.label,
   monthlySalary: person.monthlySalary ?? null,
   personalBps: person.personalBps,
   personalAmount: person.personalAmount,
   ...(person.teamShareBps === undefined ? {} : {teamShareBps: person.teamShareBps}),
   teamAmount: person.teamAmount,
   totalAmount: person.totalAmount,
  },
 };
}

export function formatIncentivePdfAmount(value: number | IncentiveExactAmount | null | undefined): string {
 if (value === null || value === undefined) return '자료 없음';
 const whole = typeof value === 'number' ? Math.trunc(value) : BigInt(value.numerator) / BigInt(value.denominator);
 return Object.is(whole, -0) ? '0' : whole.toLocaleString('ko-KR');
}
