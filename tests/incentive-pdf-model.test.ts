import assert from 'node:assert/strict';
import test from 'node:test';
import {buildIncentivePdfReport, formatIncentivePdfAmount, type IncentivePdfTarget} from '../lib/finance/incentive-pdf-model';
import {calculateIncentiveSettlement, type IncentivePeriod, type IncentiveRow} from '../lib/finance/incentive-settlement';

const row: IncentiveRow = {
 id: 'synthetic-row',
 from: '2028-01-01',
 to: '2028-01-31',
 revenue: '11001',
 eligibleCosts: 2300,
 source: '합성 집계 출처',
 note: '합성 비공개 메모',
 status: 'draft',
 revenueBasis: {kind: 'gross-vat-inclusive', vatBps: 1000},
 breakdown: {
  revenue: [{group: '결제 매출', label: '합성 결제 자료', source: '합성 매출 증빙', amount: 11001}],
  cost: [{group: '급여', label: '합성 인건비', source: '합성 급여 증빙', amount: 2300}],
  excludedCosts: [{group: '세금', label: '합성 제외 비용', source: '합성 납부 증빙', amount: 432}],
 },
 adjustments: [
  {id: 'synthetic-revenue', kind: 'revenue', amount: 374, note: '합성 추가 매출'},
  {id: 'synthetic-cost', kind: 'cost', amount: 712, note: '합성 추가 비용'},
 ],
};
const period: IncentivePeriod = {
 id: 'synthetic-period',
 label: '합성 비공개 기간 레이블',
 from: '2028-01-01',
 to: '2028-02-29',
 paymentDueDate: '2028-03-14',
 basisBps: 8000,
 teamBps: 1000,
 people: [
  {id: 'demo-person-a', label: '합성 담당 가', monthlySalary: 1234567, personalBps: 1250},
  {id: 'demo-person-b', label: '합성 담당 나', monthlySalary: 8765432, personalBps: 7750},
 ],
 rows: [row],
};

function makeReport(target: IncentivePdfTarget, input = period) {
 return buildIncentivePdfReport({
  target,
  result: calculateIncentiveSettlement(input),
  businessName: '합성 사업장',
  basisBps: input.basisBps,
  teamBps: input.teamBps,
 });
}

test('관리자 PDF에는 집계와 모든 대상자 및 월별 근거가 유지된다', () => {
 const admin = makeReport({mode: 'admin'});
 assert.equal(admin.mode, 'admin');
 assert.equal(admin.period.label, period.label);
 assert.equal(admin.basisBps, period.basisBps);
 assert.equal(admin.teamBps, period.teamBps);
 assert.equal(admin.coverage.through, '2028-01-31');
 assert.equal(admin.coverage.reviewedThrough, null);
 assert.equal(admin.coverage.latestSourceDate, '2028-01-31');
 assert.equal(admin.coverage.coveredDays, 31);
 assert.equal(admin.coverage.totalDays, 60);
 assert.equal(admin.coverage.hasDrafts, true);
 const calculated = calculateIncentiveSettlement(period);
 assert.deepEqual(admin.totals, calculated.totals);
 assert.deepEqual(admin.people, calculated.people);
 assert.deepEqual(admin.rows, calculated.rows);
 assert.equal(admin.totals.eligibleCosts, 3012);
 assert.equal(admin.rows[0].breakdown?.excludedCosts?.[0].amount, 432);
});

test('개인 PDF에는 선택된 대상자의 정보와 공통 일정만 포함된다', () => {
 const privateReport = makeReport({mode: 'individual', personId: 'demo-person-a'});
 assert.deepEqual(privateReport, {
  mode: 'individual',
  businessName: '합성 사업장',
  period: {from: '2028-01-01', to: '2028-02-29', paymentDueDate: '2028-03-14'},
  coverage: {
   hasData: true,
   complete: false,
   through: '2028-01-31',
   missingRanges: [{from: '2028-02-01', to: '2028-02-29'}],
   hasDrafts: true,
  },
  person: {label: '합성 담당 가', monthlySalary: 1234567, personalBps: 1250, personalAmount: 736, teamAmount: null, totalAmount: 736},
 });
 const secondReport = makeReport({mode: 'individual', personId: 'demo-person-b'});
 assert.equal(secondReport.mode, 'individual');
 assert.deepEqual(secondReport.person, {
  label: '합성 담당 나', monthlySalary: 8765432, personalBps: 7750, personalAmount: 4565, teamAmount: null, totalAmount: 4565,
 });
 assert.doesNotMatch(JSON.stringify(secondReport), /합성 담당 가|1234567|demo-person|합성 급여 증빙|합성 비공개/);
 assert.throws(() => makeReport({mode: 'individual', personId: 'invalid-selection'}), /정산 대상자/);
});

test('팀 배분을 개인별 예상액에 한 번만 더하고 0% 대상자와 미배정자를 구분한다', () => {
 const assigned: IncentivePeriod = {
  ...period,
  people: [
   {...period.people[0], teamShareBps: 725},
   {...period.people[1], personalBps: 2750, teamShareBps: 275},
   {id: 'demo-person-c', label: '합성 담당 다', monthlySalary: 2468123, personalBps: 5000, teamShareBps: 0},
  ],
  rows: [{...row, revenue: '1000000', eligibleCosts: 100000, adjustments: [], revenueBasis: undefined}],
 };
 const admin = makeReport({mode: 'admin'}, assigned);
 assert.equal(admin.mode, 'admin');
 assert.equal(admin.totals.teamPoolAmount, 72000);
 assert.equal(admin.totals.totalAllocation, 720000);
 assert.deepEqual(admin.people.map(p => [p.teamShareBps, p.personalAmount, p.teamAmount, p.totalAmount]), [
  [725, 90000, 52200, 142200], [275, 198000, 19800, 217800], [0, 360000, 0, 360000],
 ]);
 for (const p of admin.people) {
  const recipient = makeReport({mode: 'individual', personId: p.id}, assigned);
  assert.equal(recipient.mode, 'individual');
  assert.deepEqual(recipient.person, {
   label: p.label, monthlySalary: p.monthlySalary, personalBps: p.personalBps, personalAmount: p.personalAmount,
   teamShareBps: p.teamShareBps, teamAmount: p.teamAmount, totalAmount: p.totalAmount,
  });
  assert.doesNotMatch(JSON.stringify(recipient), /demo-person|합성 비공개|합성 급여 증빙|teamPoolAmount|teamBps|totalAllocation|personalTotal/);
  for (const other of admin.people.filter(other => other.id !== p.id)) {
   for (const confidential of [other.label, other.monthlySalary, other.totalAmount]) {
    assert.equal(JSON.stringify(recipient).includes(String(confidential)), false);
   }
  }
 }
 const missing = makeReport({mode: 'individual', personId: 'demo-person-c'}, {...assigned, rows: []});
 assert.equal(missing.mode, 'individual');
 assert.equal(missing.person.teamShareBps, 0);
 assert.equal(missing.person.teamAmount, null);
 assert.equal(missing.person.totalAmount, null);
});

test('개인 PDF는 자료 없음과 0원 산출을 구분하고 표시 단계에서만 원 미만을 절삭한다', () => {
 const empty = makeReport({mode: 'individual', personId: 'demo-person-a'}, {...period, rows: []});
 const zero = makeReport({mode: 'individual', personId: 'demo-person-a'}, {
  ...period,
  rows: [{...row, revenue: '0', adjustments: []}],
 });
 assert.equal(empty.mode, 'individual');
 assert.equal(zero.mode, 'individual');
 assert.equal(empty.coverage.hasData, false);
 assert.equal(zero.coverage.hasData, true);
 assert.equal(formatIncentivePdfAmount(empty.person.personalAmount), '자료 없음');
 assert.equal(formatIncentivePdfAmount(zero.person.personalAmount), '0');
 assert.equal(formatIncentivePdfAmount({numerator: '-19', denominator: '10', decimal: '-1.9'}), '-1');
 assert.equal(formatIncentivePdfAmount(1234.99), '1,234');
});
