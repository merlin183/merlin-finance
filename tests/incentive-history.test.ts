import assert from 'node:assert/strict';
import test from 'node:test';
import {incentiveHistoryQuerySchema,projectIncentiveHistory} from '../lib/finance/incentive-history';
import {insuranceAdvanceId} from '../lib/finance/incentive-bank-review';
import type {IncentivePeriod,IncentiveRow} from '../lib/finance/incentive-settlement';

const sourceRow=(changes:Partial<IncentiveRow>={}):IncentiveRow=>({
  id:'fixture-month',from:'2033-04-01',to:'2033-04-30',revenue:'1100.55',
  revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000},eligibleCosts:150,
  status:'draft',source:'합성 원래 출처',note:'합성 원래 메모',...changes,
});
const period:IncentivePeriod={
  id:'fixture-period',label:'합성 계약',from:'2033-04-01',to:'2033-06-30',paymentDueDate:'2033-07-01',
  basisBps:6000,teamBps:2000,people:[{id:'fixture-person',label:'합성 참여자',personalBps:2500,monthlySalary:123456}],rows:[sourceRow()],
};
const book=(beforeRows:IncentiveRow[],afterRows:IncentiveRow[])=>({
  version:9,period,revisions:[{version:8,savedAt:'2033-05-01T02:03:04.012345+00:00',beforeRows,afterRows}],nextBeforeVersion:null,
});

test('저장된 기준액과 개별 추가 내역을 대조하고 현재 조건으로 변경 전후 예상액을 산출한다',()=>{
  const before=sourceRow();
  const after=sourceRow({revenue:'1430.77',eligibleCosts:180,note:'월 정산 대조',
    adjustments:[
      {id:'fixture-extra-revenue',kind:'revenue',amount:60,note:'추가 입금'},
      {id:'fixture-extra-cost',kind:'cost',amount:40,note:'추가 지출'},
    ],
  });
  const result=projectIncentiveHistory(book([before],[after]));
  const [entry]=result.revisions;
  assert.equal(result.estimatesBasis,'current-contract');
  assert.deepEqual(result.period,{id:'fixture-period',label:'합성 계약'});
  assert.equal(entry.before.revenue?.decimal,'1000.5');
  assert.equal(entry.before.eligibleCosts,150);
  assert.equal(entry.before.profit?.decimal,'850.5');
  assert.equal(entry.before.distributableBase?.decimal,'510.3');
  assert.equal(entry.before.teamPoolAmount,102);
  assert.equal(entry.before.totalAllocation,230);
  assert.deepEqual(entry.before.people,[{id:'fixture-person',label:'합성 참여자',personalAmount:128}]);
  assert.equal(entry.after.revenue?.decimal,'1360.7');
  assert.equal(entry.after.profit?.decimal,'1140.7');
  assert.equal(entry.after.profit?.numerator,'11407');
  assert.equal(entry.after.profit?.denominator,'10');
  assert.equal(entry.after.eligibleCosts,220);
  assert.equal(entry.after.teamPoolAmount,137);
  assert.equal(entry.after.totalAllocation,308);
  assert.deepEqual(entry.after.people,[{id:'fixture-person',label:'합성 참여자',personalAmount:171}]);
  const [row]=entry.rows;
  assert.equal(row.baseRevenue?.after?.decimal,'1300.7');
  assert.equal(row.sourceRevenue?.after?.decimal,'1430.77');
  assert.deepEqual(row.baseCost,{before:150,after:180});
  assert.deepEqual(row.adjustments.map(item=>[item.change,item.after?.kind,item.after?.amount]),[['added','revenue',60],['added','cost',40]]);
  assert.deepEqual(row.evidence,[{field:'note',before:'합성 원래 메모',after:'월 정산 대조'}]);
  assert.doesNotMatch(JSON.stringify(result),/monthlySalary|beforeRows|afterRows|actor/);
});

test('배분이 정해진 계약의 변경 이력은 각 시점에 개인분과 팀 배분액을 한 번씩 합산한다',()=>{
  const raw=book([sourceRow()],[sourceRow({eligibleCosts:500})]);
  const [entry]=projectIncentiveHistory({...raw,period:{...period,people:[{...period.people[0],teamShareBps:2000}]}}).revisions;
  assert.equal(entry.before.people[0].totalAmount,230);
  assert.equal(entry.before.people[0].personalAmount,128);
  assert.equal(entry.after.people[0].totalAmount,entry.after.totalAllocation);
  assert.equal(entry.after.people[0].totalAmount,135);
  assert.doesNotMatch(JSON.stringify(entry),/monthlySalary/);
});

test('기존 이력이 없는 쪽은 미입력으로 두고 기존 형식의 행도 읽는다',()=>{
  const legacy=sourceRow({revenueBasis:undefined,adjustments:undefined,revenue:'200',eligibleCosts:30});
  const [entry]=projectIncentiveHistory(book([],[legacy])).revisions;
  assert.equal(entry.before.revenue,null);
  assert.equal(entry.before.profit,null);
  assert.equal(entry.before.people[0].personalAmount,null);
  assert.equal(entry.after.profit?.decimal,'170');
  assert.equal(entry.rows[0].change,'added');
  assert.deepEqual(entry.rows[0].range,{before:null,after:{from:legacy.from,to:legacy.to}});
  assert.equal(entry.rows[0].sourceRevenue,undefined);
});

test('같은 항목의 수정과 별도 삭제를 식별하고 4대보험 지정 변경에 비용 증감을 만들지 않는다',()=>{
  const insurance={id:'old-insurance',kind:'cost',amount:400,note:'합성 보험 항목'} as const;
  const changed={id:'revised-cost',kind:'cost',amount:110,note:'합성 원래 사유'} as const;
  const removed={id:'distinct-income',kind:'revenue',amount:50,note:'합성 입금'} as const;
  const before=sourceRow({adjustments:[insurance,changed,removed]});
  const after=sourceRow({adjustments:[
    {...insurance,id:insuranceAdvanceId('2033-04')},
    {...changed,amount:90,note:'합성 새 사유'},
  ]});
  const [entry]=projectIncentiveHistory(book([before],[after])).revisions;
  assert.deepEqual(entry.rows[0].adjustments.map(item=>[
    item.change,item.before?.amount,item.after?.amount,item.after?.classification,
  ]),[['classification',400,400,'insurance-advance'],['updated',110,90,null],['removed',50,undefined,undefined]]);
  assert.equal(entry.before.eligibleCosts,660);
  assert.equal(entry.after.eligibleCosts,640);
  const [classificationOnly]=projectIncentiveHistory(book([before],[
    sourceRow({adjustments:[{...insurance,id:insuranceAdvanceId('2033-04')},changed,removed]}),
  ])).revisions;
  assert.deepEqual(classificationOnly.before,classificationOnly.after);
  assert.equal(classificationOnly.rows[0].adjustments[0].change,'classification');
});

test('동일 비용이 복수이면 식별자 교체를 추정하지 않고 저장된 추가와 삭제로 표시한다',()=>{
  const insurance={id:'old-insurance',kind:'cost',amount:400,note:'합성 보험 항목'} as const;
  const before=sourceRow({adjustments:[insurance,{...insurance,id:'other-manual-item'}]});
  const after=sourceRow({adjustments:[{...insurance,id:insuranceAdvanceId('2033-04')}]});
  const [entry]=projectIncentiveHistory(book([before],[after])).revisions;
  assert.deepEqual(entry.rows[0].adjustments.map(item=>item.change),['removed','removed','added']);
});

test('날짜·부가세 기준·증빙 메모의 변경을 보존하며 당일 기준 근거를 이전 이력에 붙이지 않는다',()=>{
  const before=sourceRow({breakdown:{
    revenue:[{group:'현행 구성',label:'이력 화면에 넣지 않을 현행 구성',amount:800,source:'합성 구성'}],
    cost:[],
  }});
  const after=sourceRow({from:'2033-04-02',revenue:'1000.5',revenueBasis:undefined,source:'확인한 출처',status:'reviewed'});
  const [entry]=projectIncentiveHistory(book([before],[after])).revisions;
  assert.equal(entry.before.profit?.decimal,entry.after.profit?.decimal);
  const [row]=entry.rows;
  assert.equal(row.baseRevenue,undefined);
  assert.equal(row.sourceRevenue?.before?.decimal,'1100.55');
  assert.equal(row.sourceRevenue?.after?.decimal,'1000.5');
  assert.deepEqual(row.range,{before:{from:'2033-04-01',to:'2033-04-30'},after:{from:'2033-04-02',to:'2033-04-30'}});
  assert.deepEqual(row.evidence.map(item=>item.field),['source','status','revenueBasis']);
  assert.doesNotMatch(JSON.stringify(entry),/이력 화면에 넣지 않을 현행 구성/);
});

test('이력 조회의 버전과 페이지 범위를 제한하고 실제 응답의 커서를 대조한다',()=>{
  assert.deepEqual(incentiveHistoryQuerySchema.parse({periodId:'fixture-period',beforeVersion:'2',limit:'25'}),
    {periodId:'fixture-period',beforeVersion:2,limit:25});
  for(const input of [
    {periodId:'fixture-period',beforeVersion:'1'},
    {periodId:'fixture-period',beforeVersion:'2147483648'},
    {periodId:'fixture-period',beforeVersion:'2.5'},
    {periodId:'fixture-period',limit:'26'},
    {periodId:'fixture-period',limit:'0'},
    {periodId:'fixture-period',unexpected:'value'},
  ])assert.equal(incentiveHistoryQuerySchema.safeParse(input).success,false);
  const valid=book([sourceRow()],[sourceRow()]);
  assert.equal(projectIncentiveHistory({...valid,nextBeforeVersion:8}).nextBeforeVersion,8);
  assert.throws(()=>projectIncentiveHistory({...valid,nextBeforeVersion:7}),/다음 조회 위치/);
  assert.throws(()=>projectIncentiveHistory({...valid,revisions:[...valid.revisions,...valid.revisions]}),/최신순/);
});
