import test from 'node:test';
import assert from 'node:assert/strict';
import {calculateIncentiveSettlement,INCENTIVE_BANK_DRAFT_PREFIX,INCENTIVE_BANK_DRAFT_SOURCE,incentivePeriodSchema,incentiveRowSchema,type IncentivePeriod,type IncentiveRow} from '../lib/finance/incentive-settlement';

const sourceRow=(patch:Partial<IncentiveRow>={}):IncentiveRow=>({
 id:'synthetic-source',from:'2028-01-01',to:'2028-01-31',revenue:'1000',eligibleCosts:250,
 status:'reviewed',source:'합성 집계 자료',note:'합성 확인 메모',...patch,
});
const period=(patch:Partial<IncentivePeriod>={}):IncentivePeriod=>({
 id:'synthetic-period',label:'합성 정산 기간',from:'2028-01-01',to:'2028-03-31',paymentDueDate:'2028-04-14',
 basisBps:6000,teamBps:1250,
 people:[{id:'person-a',label:'합성 담당 A',personalBps:2500},{id:'person-b',label:'합성 담당 B',personalBps:1250}],
 rows:[sourceRow()],...patch,
});
function freeze<T>(value:T):T{
 if(value&&typeof value==='object'){
  Object.freeze(value);for(const nested of Object.values(value))freeze(nested);
 }
 return value;
}

test('은행 거래만 선택한 초안은 비용에 합산하되 월 전체 기초가 입력된 것으로 보지 않는다',()=>{
 const row=sourceRow({
  id:INCENTIVE_BANK_DRAFT_PREFIX+'2028-01-01',source:INCENTIVE_BANK_DRAFT_SOURCE,
  revenue:'0',eligibleCosts:0,status:'draft',
  adjustments:[{id:'clobe-bank:demo:1',kind:'cost',amount:120,note:'합성 은행 청구'}],
 });
 const result=calculateIncentiveSettlement(period({rows:[row]}));
 assert.equal(result.totals.eligibleCosts,120);
 assert.equal(result.coverage.hasData,true);
 assert.equal(result.coverage.through,null);
 assert.deepEqual(result.coverage.missingRanges,[{from:'2028-01-01',to:'2028-03-31'}]);

 const removed=calculateIncentiveSettlement(period({rows:[{...row,adjustments:[]}]}));
 assert.equal(removed.totals.eligibleCosts,null);
 assert.equal(removed.rows[0]?.id,row.id);
 const baseline=calculateIncentiveSettlement(period({rows:[{...row,revenue:'500'}]}));
 assert.equal(baseline.coverage.through,'2028-01-31');
});

test('전체 정산 기간의 손실 구간도 누적 Q에 포함하고 개인과 팀 전체 재원을 마지막에 각각 반올림한다',()=>{
 const result=calculateIncentiveSettlement(period({rows:[
  sourceRow({id:'first',revenue:'100',eligibleCosts:40}),
  sourceRow({id:'second',from:'2028-02-01',to:'2028-02-29',revenue:'10',eligibleCosts:50}),
  sourceRow({id:'third',from:'2028-03-01',to:'2028-03-31',revenue:'70',eligibleCosts:30}),
 ]}));
 assert.deepEqual(result.rows.map(row=>row.profit.decimal),['60','-40','40']);
 assert.equal(result.totals.revenue?.decimal,'180');assert.equal(result.totals.eligibleCosts,120);
 assert.equal(result.totals.profit?.decimal,'60');assert.equal(result.totals.distributableBase?.decimal,'36');
 assert.deepEqual(result.people.map(person=>person.personalAmount),[9,5]);
 assert.equal(result.totals.personalTotal,14);assert.equal(result.totals.teamPoolAmount,5);assert.equal(result.totals.totalAllocation,19);
 assert.ok(result.people.every(person=>person.teamAmount===null&&person.totalAmount===person.personalAmount));
 assert.equal(result.coverage.complete,true);assert.equal(result.coverage.through,'2028-03-31');
 assert.equal(result.coverage.reviewedThrough,'2028-03-31');assert.equal(result.coverage.totalDays,91);
});

test('정산 손실은 0원 배분으로 제한하며 다음 정산 기간으로 임의 이월하지 않는다',()=>{
 const loss=calculateIncentiveSettlement(period({rows:[sourceRow({revenue:'9',eligibleCosts:15})]}));
 assert.equal(loss.totals.profit?.decimal,'-6');assert.equal(loss.totals.distributableBase?.decimal,'0');
 assert.equal(loss.totals.totalAllocation,0);assert.ok(loss.people.every(person=>person.personalAmount===0));
 const next=calculateIncentiveSettlement(period({id:'another-period',from:'2028-04-01',to:'2028-04-30',paymentDueDate:'2028-05-14',
  rows:[sourceRow({from:'2028-04-01',to:'2028-04-30',revenue:'12',eligibleCosts:0})],
 }));
 assert.equal(next.totals.profit?.decimal,'12');assert.equal(next.totals.distributableBase?.decimal,'7.2');
 assert.equal(next.people[0].personalAmount,2);
});

test('소수점 매출·Q·P는 원 단위 또는 표시 소수로 먼저 반올림하지 않는다',()=>{
 const settings={basisBps:5000,teamBps:0,people:[{id:'single',label:'합성 대상',personalBps:10000}]};
 const below=calculateIncentiveSettlement(period({...settings,rows:[sourceRow({revenue:'0.999999',eligibleCosts:0})]}));
 assert.deepEqual(below.totals.distributableBase,{numerator:'999999',denominator:'2000000',decimal:'0.5'});
 assert.equal(below.people[0].personalAmount,0);
 const above=calculateIncentiveSettlement(period({...settings,rows:[sourceRow({revenue:'1.000001',eligibleCosts:0})]}));
 assert.equal(above.people[0].personalAmount,1);
});

test('부가세 포함 원본은 지정된 비율로 정확히 나누며 반복 소수를 정산 기준으로 자르지 않는다',()=>{
 const result=calculateIncentiveSettlement(period({basisBps:5500,teamBps:0,
  people:[{id:'single',label:'합성 대상',personalBps:10000}],
  rows:[sourceRow({revenue:'1',eligibleCosts:0,revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000}})],
 }));
 assert.deepEqual(result.totals.revenue,{numerator:'10',denominator:'11',decimal:'0.909091'});
 assert.deepEqual(result.totals.distributableBase,{numerator:'1',denominator:'2',decimal:'0.5'});
 assert.equal(result.people[0].personalAmount,1);
 const differentRate=calculateIncentiveSettlement(period({rows:[sourceRow({revenue:'12',eligibleCosts:0,revenueBasis:{kind:'gross-vat-inclusive',vatBps:2000}})]}));
 assert.equal(differentRate.totals.revenue?.decimal,'10');
 const alreadyNet=calculateIncentiveSettlement(period({rows:[sourceRow({revenue:'12',eligibleCosts:0})]}));
 assert.equal(alreadyNet.totals.revenue?.decimal,'12');
});

test('월별 추가 비용과 부가세 제외 추가 매출은 원본을 유지하면서 계약기간 손익에 한 번씩 합산한다',()=>{
 const first=sourceRow({
  revenue:'1',eligibleCosts:50,revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000},
  adjustments:[{id:'extra-revenue',kind:'revenue',amount:100,note:'추가 매출 근거'},{id:'extra-cost',kind:'cost',amount:12,note:'추가 비용 근거'}],
 });
 const second=sourceRow({
  id:'next-source',from:'2028-02-01',to:'2028-02-29',revenue:'100',eligibleCosts:120,
  adjustments:[{id:'another-cost',kind:'cost',amount:20,note:'당월 추가 비용'}],
 });
 const input=freeze(period({rows:[first,second]}));
 const before=JSON.stringify(input),result=calculateIncentiveSettlement(input);
 assert.deepEqual(result.rows[0].revenue,{numerator:'1110',denominator:'11',decimal:'100.909091'});
 assert.deepEqual(result.rows[0].baseRevenue,{numerator:'10',denominator:'11',decimal:'0.909091'});
 assert.deepEqual(result.rows.map(row=>row.eligibleCosts),[62,140]);
 assert.deepEqual(result.rows.map(row=>row.baseEligibleCosts),[50,120]);
 assert.deepEqual(result.rows.map(row=>row.profit.decimal),['38.909091','-40']);
 assert.deepEqual(result.rows.map(row=>row.adjustments),[first.adjustments,second.adjustments]);
 assert.equal(result.totals.revenue?.decimal,'200.909091');
 assert.equal(result.totals.eligibleCosts,202);
 assert.equal(result.totals.profit?.decimal,'-1.090909');
 assert.equal(result.totals.distributableBase?.decimal,'0');
 assert.equal(result.totals.personalTotal,0);assert.equal(result.totals.teamPoolAmount,0);
 assert.equal(result.totals.totalAllocation,0);assert.ok(result.people.every(person=>person.personalAmount===0));
 assert.equal(JSON.stringify(input),before);
 assert.deepEqual(calculateIncentiveSettlement(period()).rows[0].adjustments,[]);
});

test('추가 항목은 0원 이하·소수·한도 초과·중복 식별자·근거 누락을 거부한다',()=>{
 const extra={id:'extra',kind:'cost',amount:20,note:'근거'} as const;
 assert.equal(incentiveRowSchema.safeParse({...sourceRow(),adjustments:[extra]}).success,true);
 for(const adjustments of [
  null,[{...extra,amount:0}],[{...extra,amount:-1}],[{...extra,amount:0.5}],
  [{...extra,amount:10000000000000}],[{...extra,note:' '}],[{...extra,note:'x'.repeat(501)}],
  [{...extra,id:'x'.repeat(81)}],[{...extra,kind:'other'}],[{...extra,unknown:true}],
  [extra,{...extra,id:' extra '}],Array.from({length:51},(_,i)=>({...extra,id:String(i)})),
 ]){
  const row={...sourceRow(),adjustments};
  assert.equal(incentiveRowSchema.safeParse(row).success,false,JSON.stringify(adjustments));
  assert.equal(incentivePeriodSchema.safeParse({...period(),rows:[row]}).success,false);
 }
});

test('개인과 팀 반올림은 별도이며 팀 재원을 인원수로 나누거나 급여를 다시 비용·지급액에 더하지 않는다',()=>{
 const result=calculateIncentiveSettlement(period({basisBps:10000,teamBps:5000,
  people:[{id:'single',label:'합성 대상',personalBps:5000,monthlySalary:3500}],
  rows:[sourceRow({revenue:'1',eligibleCosts:0})],
 }));
 assert.equal(result.people[0].personalAmount,1);assert.equal(result.totals.teamPoolAmount,1);
 assert.equal(result.totals.totalAllocation,2);assert.equal(result.people[0].teamAmount,null);
 assert.equal(result.people[0].totalAmount,1);assert.equal(result.people[0].monthlySalary,3500);
 assert.equal(result.totals.eligibleCosts,0);
});

test('등록되지 않은 기간과 명시된 0원 자료를 구분한다',()=>{
 const missing=calculateIncentiveSettlement(period({rows:[]}));
 assert.equal(missing.coverage.hasData,false);assert.equal(missing.coverage.complete,false);
 assert.deepEqual(missing.coverage.missingRanges,[{from:'2028-01-01',to:'2028-03-31'}]);
 assert.ok(Object.values(missing.totals).every(value=>value===null));
 assert.ok(missing.people.every(person=>person.personalAmount===null&&person.teamAmount===null));
 const zero=calculateIncentiveSettlement(period({rows:[sourceRow({to:'2028-03-31',revenue:'0',eligibleCosts:0})]}));
 assert.equal(zero.coverage.hasData,true);assert.equal(zero.coverage.complete,true);
 assert.equal(zero.totals.revenue?.decimal,'0');assert.equal(zero.totals.totalAllocation,0);
});

test('자료가 있는 날짜와 없는 날짜·초안 검토 상태를 구분하고 지급 승인 상태를 만들지 않는다',()=>{
 const current=period({rows:[
  sourceRow({id:'third',from:'2028-03-01',to:'2028-03-31'}),
  sourceRow({id:'first'}),
  sourceRow({id:'second',from:'2028-02-01',to:'2028-02-29',status:'draft'}),
 ]});
 const result=calculateIncentiveSettlement(current);
 assert.equal(result.coverage.complete,true);assert.deepEqual(result.coverage.draftRowIds,['second']);
 assert.equal(result.coverage.reviewedThrough,'2028-01-31');assert.equal(result.coverage.through,'2028-03-31');
 assert.deepEqual(result.rows.map(row=>row.id),['first','second','third']);
 assert.equal(Object.hasOwn(result,'finalized'),false);
 const gap=calculateIncentiveSettlement(period({rows:[current.rows[0],current.rows[2]]}));
 assert.equal(gap.coverage.through,null);assert.equal(gap.coverage.latestSourceDate,'2028-03-31');
 assert.equal(gap.coverage.coveredDays,60);
 assert.deepEqual(gap.coverage.missingRanges,[{from:'2028-01-01',to:'2028-01-31'}]);
 assert.equal(gap.coverage.complete,false);
});

test('음수 순매출도 누적하며 입력 자료·대상자·순서를 변경하지 않고 결과는 JSON으로 보존할 수 있다',()=>{
 const input=freeze(period({rows:[sourceRow({revenue:'-3.125',eligibleCosts:2})]}));
 const before=JSON.stringify(input),result=calculateIncentiveSettlement(input);
 assert.equal(result.totals.profit?.decimal,'-5.125');assert.equal(result.totals.totalAllocation,0);
 assert.equal(JSON.stringify(input),before);assert.doesNotThrow(()=>JSON.stringify(result));
 assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
});

test('원본 행은 누락·null·잘못된 날짜·금액·상태·추가 속성·한도 초과를 거부한다',()=>{
 for(const field of ['id','from','to','revenue','eligibleCosts','status','source','note']){
  const missing={...sourceRow()} as Record<string,unknown>;delete missing[field];
  assert.equal(incentiveRowSchema.safeParse(missing).success,false,field);
  assert.equal(incentiveRowSchema.safeParse({...sourceRow(),[field]:null}).success,false,field);
 }
 for(const revenue of ['',' 1','1 ','+1','01','1e3','1.0000001','10000000000000','NaN','Infinity']){
  assert.equal(incentiveRowSchema.safeParse(sourceRow({revenue})).success,false,revenue);
 }
 for(const patch of [{id:''},{id:'x'.repeat(81)},{from:'2028-02-30'},{from:'2028-02-01',to:'2028-01-31'},
  {eligibleCosts:-1},{eligibleCosts:0.5},{eligibleCosts:10000000000000},{status:'paid'},
  {source:' '},{source:'x'.repeat(501)},{note:'x'.repeat(2001)},{extra:true},
  {revenueBasis:{kind:'gross-vat-inclusive',vatBps:-1}},
  {revenueBasis:{kind:'gross-vat-inclusive',vatBps:0.5}},
  {revenueBasis:{kind:'gross-vat-inclusive',vatBps:10001}},
 ])assert.equal(incentiveRowSchema.safeParse({...sourceRow(),...patch}).success,false,JSON.stringify(patch));
 assert.equal(incentiveRowSchema.safeParse(sourceRow({revenue:'9999999999999.999999',eligibleCosts:9999999999999})).success,true);
});

test('정산 설정은 중복 ID·기간 겹침·범위 밖 자료·비율 합계·누락된 계약 기준을 거부한다',()=>{
 const first=sourceRow();
 const invalid:unknown[]=[
  {...period(),id:'x'.repeat(81)},
  {...period(),from:'2028-04-01'},
  {...period(),paymentDueDate:'2028-03-30'},
  {...period(),basisBps:-1}, {...period(),teamBps:10001}, {...period(),basisBps:0.5},
  {...period(),people:[]}, {...period(),people:[period().people[0],period().people[0]]},
  {...period(),people:[{id:'x',label:'합성 대상',personalBps:9000}],teamBps:2000},
  {...period(),rows:[first,{...first}]},
  {...period(),rows:[first,sourceRow({id:'overlap',from:'2028-01-31',to:'2028-02-02'})]},
  {...period(),rows:[sourceRow({from:'2027-12-31'})]},
  {...period(),rows:[sourceRow({to:'2028-04-01'})]},
  {...period(),rows:Array.from({length:367},(_,i)=>sourceRow({id:String(i)}))},
  {...period(),unapprovedTeamAllocation:{'person-a':5000}},
 ];
 for(const field of ['basisBps','teamBps','people','paymentDueDate']){
  const missing={...period()} as Record<string,unknown>;delete missing[field];invalid.push(missing);
 }
 for(const input of invalid)assert.equal(incentivePeriodSchema.safeParse(input).success,false);
 assert.throws(()=>calculateIncentiveSettlement(invalid[0] as IncentivePeriod));
});
