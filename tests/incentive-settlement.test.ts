import test from 'node:test';
import assert from 'node:assert/strict';
import {attachIncentiveBreakdowns} from '../lib/finance/incentive-breakdown-source';
import {calculateIncentiveRevenueAttribution,calculateIncentiveSettlement,INCENTIVE_BANK_DRAFT_PREFIX,INCENTIVE_BANK_DRAFT_SOURCE,incentivePeriodSchema,incentiveRowSchema,type IncentivePeriod,type IncentiveRow} from '../lib/finance/incentive-settlement';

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

test('비공개 월별 근거는 허가된 장부의 사업자, 기간, 행 및 날짜가 모두 일치할 때만 연결된다',()=>{
 const ownerId='10000000-0000-4000-8000-000000000001';
 const otherOwner='10000000-0000-4000-8000-000000000002';
 const book=freeze({businessName:'합성 사업장',version:1,periods:[period()]});
 const breakdown={revenue:[{group:'정산',label:'합성 정산사',amount:1000,source:'합성 근거'}],cost:[]};
 const legacyBinding={periodId:book.periods[0].id,rowId:book.periods[0].rows[0].id,from:'2028-01-01',to:'2028-01-31',breakdown};
 const legacy=attachIncentiveBreakdowns(book,ownerId,JSON.stringify({ownerId,businessName:book.businessName,rows:[legacyBinding]}));
 assert.deepEqual(legacy.periods[0].rows[0].breakdown,breakdown);
 const excludedCosts=[{group:'세금',label:'합성 부가세 납부',amount:900,source:'합성 납부 증빙'}];
 const costAdjustmentGroups=[{id:'manual-cost',group:'합성 계정',label:'합성 추가 비용'}];
 const binding={...legacyBinding,breakdown:{...breakdown,excludedCosts,costAdjustmentGroups}};
 const config={ownerId,businessName:book.businessName,rows:[binding]};
 const raw=JSON.stringify(config);
 const attached=attachIncentiveBreakdowns(book,ownerId,raw);
 assert.deepEqual(attached.periods[0].rows[0].breakdown,{...breakdown,excludedCosts,costAdjustmentGroups});
 assert.equal(book.periods[0].rows[0].breakdown,undefined);
 const result=calculateIncentiveSettlement(attached.periods[0]);
 assert.deepEqual(result.rows[0].breakdown?.excludedCosts,excludedCosts);
 assert.deepEqual(result.rows[0].breakdown?.costAdjustmentGroups,costAdjustmentGroups);
 assert.equal(result.totals.eligibleCosts,250);
 assert.equal(attachIncentiveBreakdowns(book,otherOwner,raw),book);
 assert.equal(attachIncentiveBreakdowns(book,ownerId,'invalid json'),book);
 assert.equal(attachIncentiveBreakdowns(book,ownerId,JSON.stringify({...config,rows:[binding,binding]})),book);
 assert.equal(attachIncentiveBreakdowns(book,ownerId,JSON.stringify({...config,businessName:'다른 합성 사업장'})),book);
 for(const changes of [{periodId:'other-period'},{rowId:'other-row'},{from:'2028-01-02'},{to:'2028-01-30'}]){
  const unrelated=attachIncentiveBreakdowns(book,ownerId,JSON.stringify({...config,rows:[{...binding,...changes}]}));
  assert.equal(unrelated.periods[0].rows[0].breakdown,undefined);
 }
});

test('저장된 입출금 대사는 기존 명세를 교체하고 별도 카드 비용은 한 번만 합산한다',()=>{
 const ownerId='10000000-0000-4000-8000-000000000001';
 const row=sourceRow({
  source:'입출금 대사 · 합성 은행 원장\r\n토스 정산 | 1,100원\r\n비용 서비스 | 1,000원\r\n비용 수수료 | 30원',
  revenue:'1100',revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000},eligibleCosts:1030,
  adjustments:[{id:'card',kind:'cost',amount:50,note:'합성 별도 카드'}],
 });
 const book=freeze({businessName:'합성 사업장',version:1,periods:[period({rows:[row]})]});
 const old={group:'기타',label:'과거 합성 비용',amount:100,source:'합성 근거'};
 const raw=JSON.stringify({ownerId,businessName:book.businessName,rows:[{
  periodId:book.periods[0].id,rowId:row.id,from:row.from,to:row.to,
  breakdown:{revenue:[],cost:[old],excludedCosts:[old],costAdjustmentGroups:[{id:'card',group:'기타',label:'과거'}]},
 }]});
 for(const env of [undefined,'invalid',raw]){
  const attached=attachIncentiveBreakdowns(book,ownerId,env);
  const result=calculateIncentiveSettlement(attached.periods[0]);
  const item=result.rows[0];
  assert.deepEqual(item.breakdown?.cost.map(line=>[line.group,line.amount]),[['서비스',1000],['수수료',30]]);
  assert.equal(item.breakdown?.revenue[0].amount,1100);
  assert.equal(item.breakdown?.excludedCosts,undefined);
  assert.equal(item.breakdown?.costAdjustmentGroups,undefined);
  assert.equal(item.revenueBreakdownDifference?.decimal,'0');
  assert.equal(item.costBreakdownDifference,0);
  assert.equal(calculateIncentiveRevenueAttribution(result.rows).toss?.decimal,'1000');
  assert.equal(result.totals.eligibleCosts,1080);
  assert.deepEqual(result.totals,calculateIncentiveSettlement(book.periods[0]).totals);
 }
 assert.equal(row.breakdown,undefined);
 const changed={...book,periods:[period({rows:[{...row,eligibleCosts:1040}]})]};
 assert.equal(attachIncentiveBreakdowns(changed,ownerId,raw).periods[0].rows[0].breakdown,undefined);
});

test('입출금 대사는 부가세 제외 소수 원본과 기준 비용이 정확히 일치할 때만 연결된다',()=>{
 const source='입출금 대사 · 합성 자료\n토스 정산 | 3,500.0625원\n비용 통신비 | 250원';
 const row=sourceRow({source,revenue:'3500.062500'});
 const attach=(patch:Partial<IncentiveRow>)=>attachIncentiveBreakdowns({
  businessName:'합성 사업장',version:1,periods:[period({rows:[{...row,...patch}]})],
 },'synthetic',undefined).periods[0];
 const result=calculateIncentiveSettlement(attach({}));
 assert.equal(result.rows[0].breakdown?.revenueBaseChannel?.expectedSourceRevenue,row.revenue);
 assert.equal(calculateIncentiveRevenueAttribution(result.rows).toss?.decimal,'3500.0625');
 assert.equal(result.totals.revenue?.decimal,'3500.0625');
 const large='9999999999999.123456';
 const fullPrecision=source.replace('3,500.0625',large);
 assert.ok(attach({source:fullPrecision,revenue:large}).rows[0].breakdown);
 const invalid:Partial<IncentiveRow>[]=[
  {source:fullPrecision,revenue:'9999999999999.123455'},
  {source:source.replace('입출금 대사','일반 입력')},{source:source.replace('합성 자료','')},
  {source:source.split('\n').slice(0,2).join('\n'),eligibleCosts:0},
  {source:source+'\n비용 통신비 | 20원',eligibleCosts:270},{source:source+'\n비용 기타 | 0원'},
  {source:source+'\n토스 정산 | 20원'},{source:source+'\n합계 250원'},
  {source:source.replace('통신비','  ')},{source:source.replace('통신비','가'.repeat(81))},
  {revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000}},{revenue:'3500.062501'},{eligibleCosts:249},
  ...['35,00.0625','03500.0625','3500.0625000','+3500.0625','3,500.06,25'].map(value=>({source:source.replace('3,500.0625',value)})),
  ...['2,50','0250','250.00','2.5e2','-250'].map(value=>({source:source.replace('250원',value+'원')})),
 ];
 for(const patch of invalid)assert.equal(attach(patch).rows[0].breakdown,undefined,JSON.stringify(patch));
});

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

test('팀 재원을 한 번만 나누며 월별 증감 합은 손실 후에도 각 대상자의 지급 예상액과 같다',()=>{
 const people=[
  {...period().people[0],teamShareBps:750},{...period().people[1],teamShareBps:500},
  {id:'person-c',label:'합성 담당 C',personalBps:1000,teamShareBps:0},
 ];
 const setup=period({people,rows:[
  sourceRow({id:'first',revenue:'500',eligibleCosts:250}),
  sourceRow({id:'next',from:'2028-02-01',to:'2028-02-29',revenue:'0',eligibleCosts:300}),
  sourceRow({id:'last',from:'2028-03-01',to:'2028-03-31',revenue:'110',eligibleCosts:0}),
 ]});
 const result=calculateIncentiveSettlement(freeze(setup));
 assert.deepEqual(result.people.map(p=>[p.personalAmount,p.teamAmount,p.totalAmount]),[[9,3,12],[5,2,7],[4,0,4]]);
 assert.equal(result.totals.personalTotal,18);
 assert.equal(result.totals.teamPoolAmount,5);
 assert.equal(result.totals.totalAllocation,23);
 for(const [i,person] of result.people.entries()){
  assert.equal(result.monthlyAllocations[1].personal[i].cumulative,'0');
  assert.equal(result.monthlyAllocations.reduce((sum,row)=>sum+Number(row.personal[i].change),0),person.totalAmount);
 }
 for(const month of result.monthlyAllocations){
  assert.equal(month.personal.reduce((sum,p)=>sum+Number(p.change),0),Number(month.total.change));
 }
 const empty=calculateIncentiveSettlement({...setup,rows:[]});
 assert.ok(empty.people.every(p=>p.teamAmount===null&&p.totalAmount===null));
});

test('불완전한 팀 비율과 총액 불일치를 거절하고 모든 0% 및 원 단위 동률을 처리한다',()=>{
 const [a,b]=period().people;
 for(const people of [[{...a,teamShareBps:1250},b],[{...a,teamShareBps:1250},{...b,teamShareBps:1}],
  [{...a,teamShareBps:625.5},{...b,teamShareBps:624.5}],[{...a,teamShareBps:0},{...b,teamShareBps:0}]]){
  assert.equal(incentivePeriodSchema.safeParse(period({people})).success,false);
 }
 const zeros=calculateIncentiveSettlement(period({teamBps:0,people:[{...a,teamShareBps:0},{...b,teamShareBps:0}]}));
 assert.ok(zeros.people.every(p=>p.teamAmount===0&&p.personalAmount===p.totalAmount));
 const split=[{...b,teamShareBps:625},{...a,teamShareBps:625}];
 for(const people of [split,[...split].reverse()]){
  const result=calculateIncentiveSettlement(period({people,rows:[sourceRow({revenue:'12',eligibleCosts:0})]}));
  assert.equal(result.totals.teamPoolAmount,1);
  assert.equal(result.people.find(p=>p.id===a.id)?.teamAmount,1);
  assert.equal(result.people.find(p=>p.id===b.id)?.teamAmount,0);
 }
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

test('월별 구성은 환불과 부가세를 정확히 설명하며 기존 정산액과 추가 내역을 보존한다',()=>{
 const baseline=sourceRow({
  revenue:'100.125',eligibleCosts:50,revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000},
  adjustments:[{id:'extra-r',kind:'revenue',amount:10,note:'추가 매출'},{id:'extra-e',kind:'cost',amount:20,note:'추가 비용'}],
 });
 const breakdown={
  revenue:[
   {group:'정산처',label:'합성 정산',amount:130,source:'정산서'},
   {group:'환불',label:'합성 환불',amount:-30,source:'환불 집계'},
  ],
  cost:[
   {group:'광고',label:'합성 광고비',amount:55,source:'비용 집계'},
   {group:'광고',label:'합성 환급',amount:-2,source:'비용 집계'},
  ],
 };
 const without=calculateIncentiveSettlement(period({rows:[baseline]}));
 const withDetail=calculateIncentiveSettlement(freeze(period({rows:[{...baseline,breakdown}]})));
 const [line]=withDetail.rows;
 assert.deepEqual(withDetail.totals,without.totals);
 assert.deepEqual(withDetail.people,without.people);
 assert.deepEqual(line.breakdown,breakdown);
 assert.deepEqual(line.adjustments,baseline.adjustments);
 assert.deepEqual(line.revenueBasis,baseline.revenueBasis);
 assert.deepEqual(line.sourceRevenue,{numerator:'801',denominator:'8',decimal:'100.125'});
 assert.deepEqual(line.vatDeduction,{numerator:'801',denominator:'88',decimal:'9.102273'});
 assert.deepEqual(line.revenueBreakdownDifference,{numerator:'1',denominator:'8',decimal:'0.125'});
 assert.equal(line.costBreakdownDifference,-3);
 assert.deepEqual(withDetail,JSON.parse(JSON.stringify(withDetail)));
});

test('자료가 없는 면의 차이와 항목이 기준액에 일치하는 0원을 구분한다',()=>{
 const result=calculateIncentiveSettlement(period({rows:[sourceRow({
  breakdown:{revenue:[{group:'정산처',label:'합성 정산',amount:1000,source:'정산서'}],cost:[]},
 })]}));
 const [line]=result.rows;
 assert.deepEqual(line.sourceRevenue,line.baseRevenue);
 assert.equal(line.vatDeduction,null);
 assert.equal(line.revenueBreakdownDifference?.decimal,'0');
 assert.equal(line.costBreakdownDifference,null);
 const [legacy]=calculateIncentiveSettlement(period()).rows;
 assert.equal(legacy.breakdown,undefined);
 assert.equal(legacy.revenueBreakdownDifference,null);
 assert.equal(legacy.costBreakdownDifference,null);
});

test('인정하지 않는 지출 내역은 월별 근거에 표시하며 손익과 개인·팀 배분에 영향을 주지 않는다',()=>{
 const breakdown={revenue:[],cost:[{group:'운영비',label:'합성 운영비',amount:240,source:'합성 영수증'}]};
 const row=sourceRow({breakdown});
 const regular=calculateIncentiveSettlement(period({rows:[row]}));
 const excludedCosts=[{group:'세금',label:'합성 부가세 납부',amount:900,source:'합성 납부 증빙'}];
 const withEvidence=calculateIncentiveSettlement(freeze(period({rows:[{...row,breakdown:{...breakdown,excludedCosts}}]})));
 assert.deepEqual(withEvidence,{
  ...regular,rows:[{...regular.rows[0],breakdown:{...breakdown,excludedCosts}}],
 });
});

test('월별 구성에는 출처가 있는 제한된 수의 부호 있는 원 단위 항목만 저장한다',()=>{
 const line={group:' 정산처 ',label:' 합성 내역 ',amount:-9999999999999,source:' 정산서 '};
 const parsed=incentiveRowSchema.parse({...sourceRow(),breakdown:{revenue:[line],cost:[]}});
 assert.deepEqual(parsed.breakdown?.revenue,[{group:'정산처',label:'합성 내역',amount:-9999999999999,source:'정산서'}]);
 for(const invalid of [
  null,{revenue:[]},{revenue:[],cost:[],extra:true},
  {revenue:Array(121).fill(line),cost:[]},
  {revenue:[],cost:[],excludedCosts:Array(121).fill(line)},
  {revenue:[],cost:[],excludedCosts:[{...line,amount:0}]},
  ...[{group:' '},{group:'x'.repeat(81)},{label:''},{label:'x'.repeat(201)},
   {amount:0},{amount:1.2},{amount:10000000000000},{amount:-10000000000000},
   {source:' '},{source:'x'.repeat(121)},{extra:true}].map(patch=>({cost:[{...line,...patch}],revenue:[]})),
 ])assert.equal(incentiveRowSchema.safeParse({...sourceRow(),breakdown:invalid}).success,false,JSON.stringify(invalid));
});

test('추가 비용 분류는 항목 식별자와 표시용 과목·이름만 허용한다',()=>{
 const mapping={id:'extra',group:'합성 계정',label:'합성 비용 항목'};
 const input=sourceRow({breakdown:{revenue:[],cost:[],costAdjustmentGroups:[mapping]}});
 assert.equal(incentiveRowSchema.safeParse(input).success,true);
 for(const groups of [[{...mapping,amount:100}],[mapping,mapping],[{...mapping,group:' '}],[{...mapping,label:''}]]){
  assert.equal(incentiveRowSchema.safeParse({...input,breakdown:{...input.breakdown,costAdjustmentGroups:groups}}).success,false);
 }
});

test('확인된 매출 채널은 기준액의 부가세를 분리하고 실제 순액 조정과 미확인 잔액을 합산한다',()=>{
 const first=sourceRow({revenue:'11',revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000},eligibleCosts:0,
  to:'2028-01-20',breakdown:{revenue:[
   {group:'합성 채널 A',label:'승인 합성',source:'합성 원본',amount:6,channel:'toss'},
   {group:'합성 채널 A',label:'환불 합성',source:'합성 원본',amount:-1,channel:'toss'},
   {group:'합성 채널 B',label:'승인 합성',source:'합성 원본',amount:4,channel:'non-toss'},
   {group:'합성 채널',label:'근거 합성',source:'합성 원본',amount:2},
  ],cost:[],revenueAdjustmentChannels:[
   {id:'approved-net',channel:'non-toss'},
   {id:'excluded-cost',channel:'non-toss'},
   {id:'deleted-revenue',channel:'toss'},
  ]},adjustments:[
   {id:'approved-net',kind:'revenue',amount:7,note:'합성 순액'},
   {id:'unknown-net',kind:'revenue',amount:4,note:'합성 미확인 순액'},
   {id:'excluded-cost',kind:'cost',amount:100,note:'합성 비용'},
  ],
 });
 const second=sourceRow({id:'second',from:'2028-01-21',to:'2028-01-31',revenue:'1',eligibleCosts:0,
  breakdown:{revenue:[{group:'합성 채널 A',label:'둘째 원본',source:'합성 원본',amount:1,channel:'toss'}],cost:[]},
 });
 const result=calculateIncentiveSettlement(period({rows:[first,second]}));
 assert.equal(result.monthlyAllocations[0].revenue.decimal,'22');
 assert.deepEqual(calculateIncentiveRevenueAttribution(result.rows),{
  toss:{numerator:'61',denominator:'11',decimal:'5.545455'},
  nonToss:{numerator:'117',denominator:'11',decimal:'10.636364'},
  unclassified:{numerator:'64',denominator:'11',decimal:'5.818182'},
 });
});

const appSettlementNote='1월 앱 정산 2건 · Google 3,500원, Apple 3,300원 · 토스 외 매출. 수납월과 입금액 기준으로 가정산. 토스 매출과 포인트·캐시백·체크카드 환급 제외.';

test('저장된 앱 정산 순액은 다시 조회해도 토스 외 매출에 한 번만 표시하고 배분액을 유지한다',()=>{
 for(const gross of [true,false]){
  const row=sourceRow({
   revenue:gross?'1100':'1000',revenueBasis:gross?{kind:'gross-vat-inclusive',vatBps:1000}:undefined,
   source:`입출금 대사 · 합성 자료\n토스 정산 | ${gross?'1,100':'1,000'}원\n비용 통신비 | 250원`,
   adjustments:[
    {id:'app',kind:'revenue',amount:6800,note:appSettlementNote},
    {id:'fee',kind:'cost',amount:50,note:appSettlementNote},
   ],
  });
  const book=freeze({businessName:'합성 사업장',version:1,periods:[period({rows:[row]})]});
  const before=calculateIncentiveSettlement(book.periods[0]);
  const saved=attachIncentiveBreakdowns(book,'synthetic',undefined);
  const result=calculateIncentiveSettlement(saved.periods[0]);
  const channels=calculateIncentiveRevenueAttribution(result.rows);
  assert.equal(channels.toss?.decimal,'1000');
  assert.equal(channels.nonToss?.decimal,'6800');
  assert.equal(channels.unclassified,null);
  assert.equal(result.totals.revenue?.decimal,'7800');
  assert.equal(result.totals.eligibleCosts,300);
  assert.deepEqual(result.totals,before.totals);
  assert.deepEqual(result.people,before.people);
  assert.deepEqual(result.rows[0].adjustments,row.adjustments);
 }
});

test('명시된 채널을 앱 정산 메모보다 우선하고 모호한 입금은 미확인으로 남긴다',()=>{
 const row=sourceRow({
  breakdown:{revenue:[],cost:[],revenueBaseChannel:{channel:'toss',expectedSourceRevenue:'1000'},
   revenueAdjustmentChannels:[{id:'mapped',channel:'toss'}]},
  adjustments:[
   {id:'mapped',kind:'revenue',amount:6800,note:appSettlementNote},
   {id:'unclear',kind:'revenue',amount:30,note:'Google 입금 · 앱 정산 여부 확인 필요'},
   {id:'pending',kind:'revenue',amount:12,note:'1월 앱 정산 2건 · 합성 · 토스 외 매출 확인 필요'},
   {id:'clobe-bank:10000000-0000-4000-8000-000000000001:1',kind:'revenue',amount:6800,note:appSettlementNote},
  ],
 });
 const channels=calculateIncentiveRevenueAttribution(calculateIncentiveSettlement(period({rows:[row]})).rows);
 assert.equal(channels.toss?.decimal,'7800');
 assert.equal(channels.nonToss,null);
 assert.equal(channels.unclassified?.decimal,'6842');
});

test('원본 전체 채널은 보존된 기준액과 정확히 일치하고 세부행이 없을 때만 적용한다',()=>{
 const tagged=sourceRow({revenue:'99.512345',breakdown:{revenue:[],cost:[],
  revenueBaseChannel:{channel:'toss',expectedSourceRevenue:'99.512345'},
 }});
 const exact=calculateIncentiveRevenueAttribution(calculateIncentiveSettlement(period({rows:[tagged]})).rows);
 assert.equal(exact.toss?.decimal,'99.512345');
 assert.equal(exact.nonToss?.decimal,'0');
 assert.equal(exact.unclassified,null);
 const legacy=sourceRow({revenue:'100',breakdown:{revenue:[],cost:[],
  revenueBaseChannel:{channel:'non-toss',expectedSourceRevenue:'100.00'},
 }});
 const compatible=calculateIncentiveRevenueAttribution(calculateIncentiveSettlement(period({rows:[legacy]})).rows);
 assert.equal(compatible.nonToss?.decimal,'100');
 const withLine={...tagged,breakdown:{...tagged.breakdown!,revenue:[
  {group:'합성 채널',label:'기존 합성 자료',source:'합성 근거',amount:70},
 ]}};
 for(const row of [{...tagged,revenue:'99.512346'},withLine]){
  const changed=calculateIncentiveRevenueAttribution(calculateIncentiveSettlement(period({rows:[row]})).rows);
  assert.equal(changed.toss,null);
  assert.equal(changed.nonToss,null);
  assert.equal(changed.unclassified?.decimal,row.revenue);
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

test('월별 손익은 부가세와 추가 내역을 한 번 반영하고 월별 증감은 계약 누적 산출의 차이로 계산한다',()=>{
 const result=calculateIncentiveSettlement(period({basisBps:10000,teamBps:5000,
  people:[{id:'sole',label:'합성 대상',personalBps:5000}],
  rows:[
   sourceRow({id:'march',from:'2028-03-01',to:'2028-03-15',revenue:'0',eligibleCosts:2}),
   sourceRow({id:'jan',revenue:'0.5',eligibleCosts:0}),
   sourceRow({id:'feb-late',from:'2028-02-11',to:'2028-02-29',revenue:'0.2',eligibleCosts:0}),
   sourceRow({id:'feb-early',from:'2028-02-01',to:'2028-02-10',revenue:'0.33',eligibleCosts:0,
    revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000},adjustments:[
     {id:'synthetic-sale',kind:'revenue',amount:1,note:'합성 추가 매출'},
     {id:'synthetic-expense',kind:'cost',amount:1,note:'합성 추가 비용'},
    ],
   }),
  ],
 }));
 const months=result.monthlyAllocations;
 assert.deepEqual(months.map(month=>[month.month,month.through]),[
  ['2028-01','2028-01-31'],['2028-02','2028-02-29'],['2028-03','2028-03-15'],
 ]);
 assert.deepEqual(months.map(month=>[month.revenue.decimal,month.eligibleCosts,month.profit.decimal]),[
  ['0.5',0,'0.5'],['1.5',1,'0.5'],['0',2,'-2'],
 ]);
 assert.equal(result.totals.revenue?.decimal,'2');
 assert.equal(result.totals.eligibleCosts,3);
 assert.equal(result.totals.profit?.decimal,'-1');
 const expected=[{change:'0',cumulative:'0'},{change:'1',cumulative:'1'},{change:'-1',cumulative:'0'}];
 assert.deepEqual(months.map(month=>month.personal[0]),expected);
 assert.deepEqual(months.map(month=>month.team),expected);
 assert.deepEqual(months.map(month=>month.total.change),['0','2','-2']);
 assert.equal(Number(months[2].total.cumulative),result.totals.totalAllocation);
});

test('여러 달에 걸친 원본은 종료월에 한 번 합산하고 미입력 월과 빈 은행 초안을 표시하지 않는다',()=>{
 const spanning=sourceRow({id:'spanning',from:'2028-01-20',to:'2028-02-10'});
 const bankDraft=sourceRow({id:INCENTIVE_BANK_DRAFT_PREFIX+'2028-03-01',source:INCENTIVE_BANK_DRAFT_SOURCE,
  from:'2028-03-01',to:'2028-03-31',revenue:'0',eligibleCosts:0,status:'draft'});
 const result=calculateIncentiveSettlement(period({rows:[spanning,bankDraft]}));
 assert.deepEqual(result.monthlyAllocations.map(month=>[month.month,month.through,month.includesEarlierMonth,month.total.cumulative]),[
  ['2028-02','2028-02-10',true,String(result.totals.totalAllocation)],
 ]);
 const added=calculateIncentiveSettlement(period({rows:[spanning,{...bankDraft,
  adjustments:[{id:'clobe-bank:synthetic',kind:'cost',amount:300,note:'합성 은행 비용'}],
 }]}));
 assert.equal(added.monthlyAllocations[1].month,'2028-03');
 assert.ok(Number(added.monthlyAllocations[1].total.change)<0);
 assert.equal(Number(added.monthlyAllocations[1].total.cumulative),added.totals.totalAllocation);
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
