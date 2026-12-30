import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {cashPlanMonthlySales,tossFundingIncome,tossCashForecastPlan,tossMonthlySales} from '../lib/finance/toss-funding';
import {buildAccountFunding,type AccountFundingIncome} from '../lib/finance/account-funding';
import {buildFundingTimeline} from '../lib/finance/funding-timeline';
import {buildFundingReport} from '../lib/finance/funding-report';
import {buildCashPlan,buildCurrentCashForecast} from '../lib/finance/cash-plan';
import {CashPlanWorksheet,TossMonthlySales} from '../components/finance/cash-plan-worksheet';
import {FinancialVisibilityProvider} from '../components/finance/financial-visibility';
import {buildLatestCashBalances} from '../lib/finance/latest-cash-balances';
import {emptyDataset,type Dataset,type Transaction} from '../lib/finance/types';
import type {TossSettlement,TossSettlementGroup,TossSettlementResponse} from '../lib/toss/types';

const asOf='2027-03-31',range={from:'2027-04-01',to:'2027-04-30'};
const data:Dataset={...emptyDataset,businesses:[{id:'business',name:'합성 사업자',representative:'',kind:'법인',reserve:0,color:'#123456'}],accounts:[{id:'account',business_id:'business',name:'합성 통장',bank:'합성 은행',masked_number:'0001',opening_balance:100,opening_balance_date:asOf}],recurring:[
 {id:'early',business_id:'business',title:'합성 이른 지출',amount:200,direction:'out',day:5,start_date:range.from,end_date:null,frequency:'monthly'},
 {id:'late',business_id:'business',title:'합성 뒤 지출',amount:300,direction:'out',day:15,start_date:range.from,end_date:null,frequency:'monthly'},
]};
const receipt:AccountFundingIncome={key:'synthetic',businessId:'business',accountId:'account',date:'2027-04-10',amount:300,title:'토스 정산 입금'};
const plan=()=>({...buildCashPlan(data,asOf),businesses:buildCashPlan(data,asOf).businesses.map(item=>({...item,scheduledExpenses:item.scheduledExpenses.map(expense=>({...expense,accountId:'account'}))}))});
const group=(id:string,date:string,status:TossSettlementGroup['status']='pending'):TossSettlementGroup=>({id,businessId:'business',accountId:'account',date,merchantIds:['synthetic-mid'],amount:300,receivedAmount:status==='received'?300:0,pendingAmount:300,status,matchedTransactionIds:[],reason:null});

const sold=(key:string,date:string,amount:number,mid='shop-a'):TossSettlement=>({
 merchant_id:mid,business_id:'business',account_id:'account',transaction_key:key,payment_key:'same-payment',
 sold_date:date,amount,paid_out_date:'2027-05-04',pay_out_amount:amount>0?970:-97,fee_amount:30,synced_at:'2027-04-16T16:00:00Z',
});
const ledger:TossSettlementResponse={
 configured:true,lastSyncedAt:'2027-04-16T16:00:00Z',range:{from:'2027-03-01',to:'2027-07-01'},
 merchants:['shop-a','shop-b','shop-c'].map((merchantId,i)=>({merchantId,businessId:i===2?'other':'business',accountId:'account',label:'합성 상점'})),
 settlements:[
  sold('previous','2027-03-31',850),sold('first','2027-04-01',1000),sold('first','2027-04-01',1000),
  sold('partial','2027-04-02',-100),sold('first','2027-04-17',400,'shop-b'),sold('future','2027-04-18',500),
  sold('wrong-business','2027-04-10',750,'shop-c'),{...sold('wrong-account','2027-04-10',750),account_id:'another'},
 ],
};

test('월 누적매출은 매출일 기준 월초부터 KST 동기화일까지 상점별 승인·부분취소를 한 번만 합산한다',()=>{
 const sales=tossMonthlySales(['business','other','offline'],ledger,{from:'2027-03-30',to:'2027-05-02'},'2027-04-18');
 assert.deepEqual(sales.get('business'),[
  {month:'2027-03',amount:850,through:'2027-03-31',status:'ready'},
  {month:'2027-04',amount:1300,through:'2027-04-17',status:'ready'},
  {month:'2027-05',amount:null,through:null,status:'future'},
 ]);
 assert.equal(sales.get('other')![1].amount,0);
 assert.equal(sales.get('offline')![1].status,'unlinked');
 const partial={from:'2027-04-12',to:'2027-04-15'};
 assert.deepEqual(tossMonthlySales(['business'],ledger,partial,'2027-04-18').get('business')![0],
  {month:'2027-04',amount:900,through:'2027-04-15',status:'ready'});
 assert.equal(tossMonthlySales(['business'],ledger,range,'2027-04-01').get('business')![0].amount,1000);
});

test('이전 저장분·조회 실패·미동기화·부호 이상을 0원으로 표시하지 않는다',()=>{
 const lookup=(source:TossSettlementResponse|null,failed=false)=>tossMonthlySales(['business'],source,range,'2027-04-20',failed).get('business')![0];
 assert.equal(lookup(null).status,'loading');
 assert.equal(lookup(null,true).status,'error');
 assert.equal(lookup({...ledger,lastSyncedAt:null}).status,'unsynced');
 assert.equal(lookup({...ledger,configured:false}).status,'unlinked');
 assert.equal(lookup({...ledger,settlements:[{...sold('unknown','2027-04-15',200),pay_out_amount:-190}]}).status,'review');
 const old=tossMonthlySales(['business'],{...ledger,settlements:[sold('history','2027-02-01',200)]},{from:'2026-12-15',to:'2027-02-28'},'2027-04-20');
 assert.deepEqual(old.get('business')!.map(row=>[row.amount,row.status]),[[null,'unavailable'],[null,'unavailable'],[200,'archived']]);
 const html=renderToStaticMarkup(createElement(TossMonthlySales,{sales:old.get('business')}));
 assert.match(html,/2026년 12월 토스 누적매출.*자료 없음.*2027년 2월 토스 누적매출.*저장분.*200원/);
});

const deposit=(id:string,amount:number,fields:Partial<Transaction>={}):Transaction=>({
 id,amount,business_id:'business',account_id:'account',txn_date:'2027-04-01',direction:'in',description:'합성 매출',
 category_id:'매출',raw_gwamok:'',is_internal:false,upload_id:null,balance:null,tax_invoice:false,
 dedup_hash:id,manually_classified:false,...fields,
});
const withDeposits=(...transactions:Transaction[]):Dataset=>({
 ...data,transactions,
 categories:['매출','지급수수료','대여금','이자수익'].map(name=>({id:name,name,group_name:'합성',is_operating:true,is_internal:false})),
});

test('토스 외 매출은 월초부터 앱 정산과 매출 입금을 한 번씩만 세고 토스 동기화일 이후 입금도 포함한다',()=>{
 const apple=deposit('apple',400,{description:'APPLEINC.'});
 const input=withDeposits(
  apple,{...apple},deposit('same-day',400),
  deposit('google',800,{category_id:'지급수수료',source_details:{detail:'KR-GOOGLE'},txn_date:'2027-04-19'}),
  deposit('app',600,{category_id:null,source_details:{detail:'DBSLAASF'}}),
  deposit('previous',100,{txn_date:'2027-03-31'}),deposit('future',200,{txn_date:'2027-04-21'}),
  deposit('toss',500,{description:'토스페이먼츠주식회사'}),deposit('short',700,{description:'tosspaymen'}),
  deposit('matched',300),deposit('out',100,{direction:'out',description:'KR-GOOGLE'}),
 );
 const groups=[{...group('paid','2027-04-01','received'),matchedTransactionIds:['matched']}];
 const period={from:'2027-04-12',to:'2027-04-30'};
 const rows=cashPlanMonthlySales(input,ledger,groups,period,'2027-04-20').get('business')!;
 assert.equal(rows[0].amount,1300);
 assert.equal(rows[0].bank?.nonToss,2200);
 assert.equal(cashPlanMonthlySales(input,ledger,groups,{...period,to:'2027-04-18'},'2027-04-20').get('business')![0].bank?.nonToss,1400);
 const html=renderToStaticMarkup(createElement(TossMonthlySales,{sales:rows}));
 assert.match(html,/토스 누적매출.*1,300원/);
 assert.match(html,/토스 외 매출.*2,200원/);
 assert.doesNotMatch(html,/토스 정산 입금/);
 const failed=cashPlanMonthlySales(input,null,groups,period,'2027-04-20',true).get('business')![0];
 assert.equal(failed.status,'error');
 assert.equal(failed.bank?.nonToss,2200);
});

test('반환·이체·다른 사업자 계좌는 토스 외 매출에서 제외하고 매출 없음과 원장 없음·미래를 구분한다',()=>{
 const input=withDeposits(
  deposit('check',30,{description:'체크입금'}),deposit('points',60,{description:'포인트 환급'}),
  deposit('back',100,{description:'카드 캐시백'}),deposit('internal',50,{is_internal:true}),
  deposit('loan',90,{category_id:'대여금',description:'APPLEINC'}),deposit('linked',40),
  deposit('wrong',110,{account_id:'wrong-account'}),deposit('fee',80,{category_id:'지급수수료',description:'기타 GOOGLE'}),
  deposit('interest',10,{category_id:'이자수익'}),
 );
 input.links=[{id:'link',in_transaction_id:'linked',out_transaction_id:'internal-out'}];
 const rows=cashPlanMonthlySales(input,ledger,[],{from:'2027-03-30',to:'2027-05-01'},'2027-04-20').get('business')!;
 assert.deepEqual(rows.map(row=>[row.bank?.status,row.bank?.nonToss]),[['unavailable',null],['ready',0],['future',null]]);
});

test('전각 앱 정산 적요는 식별하고 이전 달 날짜만 있는 입금은 제외하며 같은 ID의 다른 금액은 검토로 남긴다',()=>{
 const bank=(...rows:Transaction[])=>cashPlanMonthlySales(withDeposits(...rows),ledger,[],range,'2027-04-20').get('business')![0].bank!;
 const apple=deposit('store',490,{category_id:'지급수수료',source_details:{detail:'ＡＰＰＬＥ　ＩＮＣ'}});
 assert.equal(bank(apple,deposit('prior-date',230,{description:'20270330'})).nonToss,490);
 const conflict=bank(apple,{...apple,amount:590});
 assert.equal(conflict.status,'review');
 assert.equal(conflict.nonToss,null);
});

test('상점 없는 사업자는 실제 토스 정산 입금만 별도로 표시하고 토스 외 매출과 함께 마스킹한다',()=>{
 const offline={business_id:'offline',account_id:'offline-account'};
 const input=withDeposits(
  deposit('year-end',4321,{...offline,txn_date:'2026-12-01'}),
  deposit('received',5678,{...offline,txn_date:'2026-12-28',source_details:{detail:'토스페이먼츠'}}),
  deposit('new-year',34,{...offline,txn_date:'2027-01-01'}),
  deposit('other-owner',2000,{account_id:offline.account_id,txn_date:'2026-12-02'}),
 );
 input.businesses=[...data.businesses,{...data.businesses[0],id:'offline',name:'별도 사업자'}];
 input.accounts=[...data.accounts,{...data.accounts[0],id:offline.account_id,business_id:offline.business_id}];
 const rows=cashPlanMonthlySales(input,ledger,[],{from:'2026-12-25',to:'2027-01-02'},'2027-01-02').get('offline')!;
 assert.deepEqual(rows.map(row=>[row.month,row.bank?.nonToss]),[['2026-12',4321],['2027-01',34]]);
 assert.equal(rows[0].bank?.tossPayout,5678);
 const component=createElement(TossMonthlySales,{sales:rows});
 const html=renderToStaticMarkup(component);
 assert.doesNotMatch(html,/미연동|토스 누적매출/);
 assert.match(html,/토스 정산 입금.*5,678원/);
 assert.match(html,/토스 외 매출.*4,321원/);
 assert.doesNotMatch(renderToStaticMarkup(createElement(TossMonthlySales,{sales:[rows[1]]})),/토스 정산 입금|미연동/);
 const hidden=renderToStaticMarkup(createElement(FinancialVisibilityProvider,null,component));
 assert.match(hidden,/금액 숨김/);
 assert.doesNotMatch(hidden,/4,?321|5,?678|34원/);
});

test('정산은 미래 미입금만 계획에 반영하고 과거·입금완료·조회범위 밖·중복 ID는 제외한다',()=>{
 const rows=[group('future','2027-04-10'),group('future','2027-04-10'),group('received','2027-04-11','received'),group('past','2027-03-30'),group('today',asOf),group('later','2027-05-01'),group('check','2027-04-12','confirmation-needed')];
 const incoming=tossFundingIncome(rows,range,asOf);
 assert.deepEqual(incoming,[{key:'future',businessId:'business',accountId:'account',date:'2027-04-10',title:'토스 정산 입금',amount:300}]);
});

test('뒤에 들어올 정산금으로 앞선 부족액을 지우지 않고 같은 부족액을 재요청하지 않는다',()=>{
 const source=plan();
 const funding=buildAccountFunding(source.businesses,new Map(),'registered',[receipt]);
 const account=funding[0].accounts[0];
 assert.equal(account.snapshot.balance,100);assert.equal(account.afterExpenses,-400);assert.equal(account.afterIncome,-100);
 assert.equal(account.requiredTopUp,100);assert.equal(account.firstDatedShortfall,'2027-04-05');
 const timeline=buildFundingTimeline(funding,range,asOf);
 const fifth=timeline.days.find(day=>day.date==='2027-04-05')!,tenth=timeline.days.find(day=>day.date==='2027-04-10')!,fifteenth=timeline.days.find(day=>day.date==='2027-04-15')!;
 assert.equal(fifth.additionalTopUp,100);assert.equal(fifth.accounts[0].projectedBalance,-100);
 assert.equal(tenth.income,300);assert.equal(tenth.cumulativeTopUp,100);assert.equal(tenth.accounts[0].projectedBalance,200);
 assert.equal(fifteenth.additionalTopUp,0);assert.equal(fifteenth.cumulativeTopUp,100);
 assert.equal(timeline.days.reduce((sum,day)=>sum+(day.additionalTopUp??0),0),100);
 const report=buildFundingReport(source.businesses,new Map(),'registered',range,asOf,[receipt]);
 assert.equal(report.requiredTopUp,100);assert.equal(report.datedRequiredTopUp,100);assert.deepEqual(report.businesses[0].rows.map(row=>row.date),['2027-04-05']);
});

test('정산이 다른 계좌나 사업자의 지출을 상계하지 않는다',()=>{
 const source=plan();
 const other={...source.businesses[0].accounts[0],account:{...data.accounts[0],id:'other-account'}};
 source.businesses[0].accounts.push(other);
 const funding=buildAccountFunding(source.businesses,new Map(),'registered',[{...receipt,accountId:'other-account'}]);
 assert.equal(funding[0].accounts.find(item=>item.account.id==='account')!.requiredTopUp,400);
 assert.equal(funding[0].accounts.find(item=>item.account.id==='other-account')!.requiredTopUp,0);
 assert.equal(funding[0].requiredTopUp,400);
});

test('이미 같은 수입이 등록되어 있어도 토스 그래프 시나리오는 한 번만 더하고 기존 계획은 유지한다',()=>{
 const source=plan();source.businesses[0].scheduledIncome=[{date:receipt.date,title:'합성 수동 수입',amount:300,direction:'in',frequency:'once',recurringId:'manual-income',businessId:'business'}];
 source.businesses[0].income=300;
 const provider=tossCashForecastPlan(source,[receipt]);
 assert.equal(source.businesses[0].scheduledIncome[0].recurringId,'manual-income');assert.equal(provider.businesses[0].scheduledIncome.length,1);
 const graph=buildCurrentCashForecast(provider);
 assert.equal(graph.find(day=>day.date==='2027-04-10')!.business,200);
 assert.equal(provider.businesses[0].balance,100);
});

test('지출계획표는 현재 잔액과 기존 가용자금을 보존하고 정산 반영 금액을 별도로 표시한다',()=>{
 const source=plan(),latest=new Map(buildLatestCashBalances(data,asOf).businesses.map(item=>[item.business.id,item]));
 const monthlySales=tossMonthlySales(['business'],ledger,range,'2027-04-18');
 const worksheet=createElement(CashPlanWorksheet,{plans:source.businesses,estimates:new Map(),worksheetBusinesses:new Map(),latestBalances:latest,basis:'registered',selectedBusiness:'',onOpenDetail:()=>{},onEditBusiness:()=>{},settlementIncome:new Map([['business',300]]),monthlySales});
 const html=renderToStaticMarkup(worksheet);
 assert.match(html,/합성 사업자.*4월 토스 누적매출.*17일까지.*1,300원.*기간 전체 계획/);
 const hidden=renderToStaticMarkup(createElement(FinancialVisibilityProvider,null,worksheet));
 assert.match(hidden,/4월 토스 누적매출.*금액 숨김/);
 assert.doesNotMatch(hidden,/1,300|1300/);
 assert.match(html,/현재 기록 잔액[\s\S]*?>100<\/dd>/);assert.match(html,/토스 입금 예정<\/dt><dd>\+300/);
 assert.match(html,/가용자금 [\s\S]*?-400<\/dd>/);assert.match(html,/정산 반영 가용자금<\/dt><dd[^>]*>-100<\/dd>/);
 assert.equal(source.businesses[0].balance,100);
});
