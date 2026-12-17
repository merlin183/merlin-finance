import assert from 'node:assert/strict';
import test from 'node:test';
import {
 applyIncentiveBankReview,
 findIncentiveBankAdjustment,
 insuranceAdvanceId,
 insuranceAdvanceMonth,
 insuranceAdvanceRowMonth,
 recognizedInsuranceAdvanceMonths,
 validateIncentiveBankSave,
 type IncentiveBankEvidence,
 type IncentiveBankEdit,
 type IncentiveBankRow,
} from '../lib/finance/incentive-bank-review';
import {
 calculateIncentiveSettlement,
 isIncentiveBankDraft,
 type IncentivePeriod,
 type IncentiveRow,
} from '../lib/finance/incentive-settlement';

const account='63e48b4a-d0fa-4c50-a7cb-4df35a74104d';
const otherAccount='9a8b7154-a761-4d63-a604-50414ca8ed0d';
const sourceId=(transaction:number,accountId=account)=>`clobe-bank:${accountId}:${transaction}`;
const source=(id=21,patch:Partial<IncentiveBankRow>={}):IncentiveBankRow=>({
 id:sourceId(id),date:'2028-01-08',time:'10:11:30',account:'합성 계좌',
 description:'합성 은행 원본',direction:'out',amount:1200,category:'합성 원본 분류',...patch,
});
const baseline=(patch:Partial<IncentiveRow>={}):IncentiveRow=>({
 id:'january',from:'2028-01-01',to:'2028-01-31',revenue:'3400',eligibleCosts:900,
 status:'reviewed',source:'합성 월 기준',note:'원본 월 메모',...patch,
});
const settings=(rows:IncentiveRow[]=[baseline()]):IncentivePeriod=>({
 id:'synthetic-period',label:'합성 정산',from:'2028-01-01',to:'2028-03-31',paymentDueDate:'2028-04-30',
 basisBps:8000,teamBps:0,people:[{id:'person-1',label:'합성 담당자',personalBps:5000}],rows,
});
const edit:IncentiveBankEdit={kind:'cost',amount:575,note:'선택한 비용 메모'};
const asOf='2028-02-18';

test('선택한 은행 거래의 적용 금액만 합산하며 다른 자료와 원본은 보존한다',()=>{
 const unrelated={id:'manual-record',kind:'revenue',amount:300,note:'기존 수동 항목'} as const;
 const period=settings([baseline({adjustments:[unrelated]})]);
 const transaction=Object.freeze(source());
 Object.freeze(period.rows[0].adjustments);
 Object.freeze(period.rows[0]);
 Object.freeze(period.rows);
 Object.freeze(period);
 const before=JSON.stringify(period);
 const rows=applyIncentiveBankReview(period,transaction,edit,asOf);
 const revised={...period,rows};
 const selected=findIncentiveBankAdjustment(revised,transaction.id);
 assert.deepEqual(selected?.adjustment,{id:transaction.id,...edit});
 assert.deepEqual(rows[0].adjustments,[unrelated,{id:transaction.id,...edit}]);
 assert.deepEqual({...rows[0],adjustments:[unrelated]},period.rows[0]);
 assert.equal(calculateIncentiveSettlement(revised).totals.eligibleCosts,1475);
 assert.equal(JSON.stringify(period),before);
 assert.equal(transaction.amount,1200);
 assert.equal(transaction.description,'합성 은행 원본');
});

test('같은 은행 식별자의 재반영은 쌓이지 않고 직접 수정만 반영한다',()=>{
 const transaction=source();
 const period=settings(applyIncentiveBankReview(settings(),transaction,edit,asOf));
 assert.deepEqual(applyIncentiveBankReview(period,transaction,edit,asOf),period.rows);
 const revisedEdit={kind:'revenue',amount:120,note:'  수정된 메모  '} as const;
 const revised=settings(applyIncentiveBankReview(period,transaction,revisedEdit,asOf));
 assert.deepEqual(findIncentiveBankAdjustment(revised,transaction.id)?.adjustment,
  {id:transaction.id,kind:'revenue',amount:120,note:'수정된 메모'});
 assert.equal(revised.rows[0].adjustments?.length,1);
 const secondAccount=source(21,{id:sourceId(21,otherAccount)});
 const multiple=settings(applyIncentiveBankReview(revised,secondAccount,edit,asOf));
 assert.equal(multiple.rows[0].adjustments?.length,2);
 assert.equal(period.rows[0].adjustments?.[0].amount,575);
});

test('미입력 월은 오늘과 이웃 자료로 제한한 초안을 만들어 잔여 구간까지 이어 쓴다',()=>{
 const early=baseline({id:'feb-base-first',from:'2028-02-05',to:'2028-02-08'});
 const late=baseline({id:'feb-base-last',from:'2028-02-20',to:'2028-02-25'});
 const transaction=source(21,{date:'2028-02-14'});
 const period=settings([early,late]);
 const reviewed=settings(applyIncentiveBankReview(period,transaction,edit,asOf));
 const draft=findIncentiveBankAdjustment(reviewed,transaction.id)?.row;
 assert.ok(draft);
 assert.equal(draft.from,'2028-02-09');
 assert.equal(draft.to,asOf);
 assert.equal(draft.revenue,'0');
 assert.equal(draft.eligibleCosts,0);
 assert.ok(isIncentiveBankDraft(draft));
 assert.deepEqual(reviewed.rows.slice(0,2),[early,late]);
 const next=source(22,{date:'2028-02-19'});
 const extended=settings(applyIncentiveBankReview(reviewed,next,edit,'2028-02-23'));
 const sameDraft=findIncentiveBankAdjustment(extended,next.id)?.row;
 assert.equal(sameDraft?.id,draft.id);
 assert.equal(sameDraft?.to,'2028-02-19');
 assert.equal(sameDraft?.adjustments?.length,2);
 assert.equal(extended.rows.length,3);
 const result=calculateIncentiveSettlement(extended);
 assert.equal(result.coverage.coveredDays,10);
 assert.ok(result.coverage.missingRanges.some(range=>range.from==='2028-02-09'&&range.to==='2028-02-19'));
});

test('계약이 월 중간에 시작하거나 끝날 때 초안은 계약 범위만 사용한다',()=>{
 const period={...settings([]),from:'2028-02-11',to:'2028-02-24'};
 const rows=applyIncentiveBankReview(period,source(21,{date:'2028-02-16'}),edit,'2028-03-02');
 assert.equal(rows[0].from,'2028-02-11');
 assert.equal(rows[0].to,'2028-02-24');
});

test('반영 취소는 해당 추가 내역만 지우고 저장된 초안 식별자는 유지한다',()=>{
 const transaction=source(21,{date:'2028-02-16'});
 const reviewed=settings(applyIncentiveBankReview(settings([]),transaction,edit,asOf));
 const draftId=reviewed.rows[0].id;
 const removed=settings(applyIncentiveBankReview(reviewed,transaction,null,asOf));
 assert.equal(removed.rows[0].id,draftId);
 assert.equal(findIncentiveBankAdjustment(removed,transaction.id),undefined);
 assert.deepEqual(removed.rows[0].adjustments,[]);
 assert.equal(calculateIncentiveSettlement(removed).coverage.hasData,false);
 assert.equal(applyIncentiveBankReview(removed,transaction,null,asOf),removed.rows);
 const next=applyIncentiveBankReview(removed,transaction,edit,asOf);
 assert.deepEqual(next,reviewed.rows);
});

test('범위 밖 거래와 올바르지 않은 정보는 반영하지 않고 금액 입력 기준을 지킨다',()=>{
 const period=settings();
 for(const date of ['2027-12-31','2028-04-01','2028-02-19','2028-02-30']){
  assert.throws(()=>applyIncentiveBankReview(period,source(21,{date}),edit,asOf),/정산 기간/);
 }
 assert.throws(()=>applyIncentiveBankReview(period,source(21,{id:'invalid'}),edit,asOf),/식별자/);
 for(const invalid of [{...edit,amount:0},{...edit,amount:0.5},{...edit,note:' '}]){
  assert.throws(()=>applyIncentiveBankReview(period,source(),invalid,asOf),/금액과 메모/);
 }
 const full=baseline({adjustments:Array.from({length:50},(_,i)=>({
  id:sourceId(i+1),kind:'cost',amount:20,note:'기존 항목',
 }))});
 assert.throws(()=>applyIncentiveBankReview(settings([full]),source(51),edit,asOf),/추가 내역 수/);
 assert.equal(applyIncentiveBankReview(settings([full]),source(50),edit,asOf)[0].adjustments?.length,50);
});

test('안정 식별자가 다른 기간에 이미 있거나 중복된 스냅샷은 더하지 않는다',()=>{
 const transaction=source();
 const reviewed=settings(applyIncentiveBankReview(settings(),transaction,edit,asOf));
 assert.throws(()=>applyIncentiveBankReview(reviewed, {...transaction,date:'2028-02-17'},edit,asOf),/거래일이 바뀌었습니다/);
 const first=reviewed.rows[0];
 const second=baseline({id:'february',from:'2028-02-01',to:'2028-02-18',adjustments:first.adjustments});
 assert.throws(()=>applyIncentiveBankReview(settings([first,second]),transaction,edit,asOf),/중복/);
});

const advanceCost = {id:insuranceAdvanceId('2027-12'),kind:'cost',amount:4567,note:'합성 보험료'} as const;
const priorPeriod = (row:Partial<IncentiveRow>={}) => ({
 ...settings([baseline({id:'previous-month',from:'2027-12-01',to:'2027-12-16',adjustments:[advanceCost],...row})]),
 id:'previous-period',from:'2027-10-01',to:'2027-12-31',
});
const reviewedProof=(id:string,insuranceMonth?:string):IncentiveBankEvidence=>({
 id,insuranceMonth,fetchedAt:'2028-01-08T10:00:00.000Z',signature:'synthetic-test-signature',
});

test('납부 전 비용 지정은 귀속월과 기존 수동 비용을 대조하며 인정 비용을 바꾸지 않는다',()=>{
 const original=priorPeriod({adjustments:[{...advanceCost,id:'manual-old'}]});
 const designated=priorPeriod();
 assert.equal(insuranceAdvanceMonth(advanceCost.id),'2027-12');
 assert.equal(insuranceAdvanceMonth('insurance-advance:2027-13'),undefined);
 assert.equal(insuranceAdvanceRowMonth({from:'2027-12-15',to:'2028-01-04'}),undefined);
 assert.deepEqual([...recognizedInsuranceAdvanceMonths([designated,settings()])],['2027-12']);
 validateIncentiveBankSave([original,settings()], original.id,designated.rows,undefined,()=>false);
 assert.equal(calculateIncentiveSettlement(original).totals.eligibleCosts,calculateIncentiveSettlement(designated).totals.eligibleCosts);
 assert.throws(()=>validateIncentiveBankSave([original], original.id,
  priorPeriod({adjustments:[{...advanceCost,amount:4568}]}).rows,undefined,()=>false),/기존 수동 비용/);
 assert.throws(()=>recognizedInsuranceAdvanceMonths([priorPeriod({to:'2028-01-01'})]),/귀속월/);
 assert.throws(()=>recognizedInsuranceAdvanceMonths([designated,{...designated,id:'another-contract'}]),/이미 반영/);
});

test('다음 기간에 납부한 같은 달 보험료 여러 건은 금액 관계없이 기반영으로 중복을 막는다',()=>{
 const settled=priorPeriod();
 const following=settings();
 for(const id of [101,102]){
  const unmarked = source(id,{insuranceMonth:'2027-12'});
  const storedRows=applyIncentiveBankReview(following,unmarked,edit,asOf);
  const row={...unmarked,coveredInsuranceMonth:'2027-12'};
  assert.throws(()=>applyIncentiveBankReview(following,row,edit,asOf),/이미 정산에 반영/);
  assert.throws(()=>validateIncentiveBankSave([settled,following],following.id,storedRows,reviewedProof(row.id,'2027-12'),()=>true),/이미 정산에 반영/);
  assert.throws(()=>validateIncentiveBankSave([settled,following],following.id,storedRows,undefined,()=>true),/다시 조회/);
  assert.deepEqual(applyIncentiveBankReview({...following,rows:storedRows},row,null,asOf),[{...following.rows[0],adjustments:[]}]);
 }
});

test('다른 귀속월 보험료와 일반 출금만 최신 증거로 새로 반영하고 기존 은행 식별자 중복을 막는다',()=>{
 const settled=priorPeriod();
 const current=settings();
 for(const month of ['2028-01',undefined]){
  const row=source(201,{insuranceMonth:month});
  const rows=applyIncentiveBankReview(current,row,edit,asOf);
  const evidence=reviewedProof(row.id,month);
  validateIncentiveBankSave([settled,current],current.id,rows,evidence,value=>value===evidence);
  assert.throws(()=>validateIncentiveBankSave([settled,current],current.id,rows,evidence,()=>false),/다시 조회/);
  validateIncentiveBankSave([settled,{...current,rows}],current.id,rows,undefined,()=>false);
  const other=priorPeriod({adjustments:[advanceCost,{id:row.id,...edit}]});
  assert.throws(()=>validateIncentiveBankSave([other,current],current.id,rows,evidence,()=>true),/같은 은행 거래/);
 }
});
