import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CashPlanWorksheet} from '../components/finance/cash-plan-worksheet';
import {buildEditableCashPlan} from '../lib/finance/editable-cash-plan';
import {buildCashPlanWorksheetModel} from '../lib/finance/cash-plan-worksheet-model';
import {buildCashCalendarModel} from '../lib/finance/cash-calendar';
import {buildAccountFunding} from '../lib/finance/account-funding';
import {buildLatestCashBalances} from '../lib/finance/latest-cash-balances';
import {cashEstimateSourceKey} from '../lib/finance/cash-estimates';
import {cashPlanPaymentConfirmationChange} from '../lib/finance/cash-plan-payment-confirmation';
import {mergeCashPlanCategory} from '../lib/finance/cash-plan-category';
import {cashPlanActualCategoryConflict} from '../components/finance/cash-plan-actual-category-dialog';
import {FinancialVisibilityContext} from '../components/finance/financial-visibility';
import {financialDisplayValue,redactFinancialText} from '../lib/finance/financial-visibility';
import type {CashPlanEdit} from '../lib/finance/cash-plan-edits';
import type {BankPlanActual,BankPlanCoverage} from '../lib/finance/clobe-plan-actuals';
import {emptyDataset,type Dataset,type Transaction} from '../lib/finance/types';

const range={from:'2027-04-01',to:'2027-04-30'},asOf='2027-04-12';
const transaction=(id:string,date:string,amount:number,description:string):Transaction=>({id,business_id:'business',account_id:'account',txn_date:date,amount,direction:'out',balance:null,description,raw_gwamok:'',category_id:'fees',upload_id:null,is_internal:false,tax_invoice:false,dedup_hash:id,manually_classified:false});
const bankActual=(amount:number,description='합성 서비스'):BankPlanActual=>({account_id:'account',business_id:'business',external_transaction_id:'synthetic-bank-outflow',txn_date:'2027-04-06',txn_time:'12:00:00',amount,balance:1000000,description,party:null,source_details:null,currency:'KRW',source:'clobe',collected_at:'2027-04-12T03:00:00Z',synced_at:'2027-04-12T04:00:00Z',transaction_id:null});
const bankCoverage=(overrides:Partial<BankPlanCoverage>={}):BankPlanCoverage=>({account_id:'account',business_id:'business',from:'2027-04-01',to:asOf,collected_at:'2027-04-12T03:00:00Z',synced_at:'2027-04-12T04:00:00Z',status:'complete',reason:null,currency:'KRW',source:'clobe',...overrides});
const dataset=(transactions:Transaction[]=[],extra:Partial<Dataset>={}):Dataset=>({...emptyDataset,
 businesses:[{id:'business',name:'합성 사업자',representative:'',kind:'법인',reserve:0,color:'#123456'}],
 accounts:[{id:'account',business_id:'business',name:'합성 계좌',bank:'합성 은행',masked_number:'0001',opening_balance:2000000,opening_balance_date:'2027-03-31'}],
 categories:[{id:'fees',name:'합성 비용',group_name:'영업지출',is_internal:false,is_operating:true}],transactions,...extra,
});
function render(data:Dataset,basis:'estimated'|'registered'='estimated',edits:CashPlanEdit[]=[],options:{saving?:boolean;confirmingKey?:string;range?:typeof range;asOf?:string;onEditActualCategory?:()=>void;amountsVisible?:boolean}={}){
 const {range:selected=range,asOf:now=asOf,amountsVisible,...componentOptions}=options;
 const editable=buildEditableCashPlan(data,selected,now,edits);
 const worksheet=buildCashPlanWorksheetModel({data,editable,basis,range:selected,asOf:now});
 const worksheetElement=createElement(CashPlanWorksheet,{
  plans:editable.plan.businesses,estimates:new Map(editable.estimates.businesses.map(item=>[item.business.id,item])),
  worksheetBusinesses:new Map(worksheet.businesses.map(item=>[item.businessId,item])),
  latestBalances:new Map(buildLatestCashBalances(data,now).businesses.map(item=>[item.business.id,item])),
  basis,range:selected,selectedBusiness:'',onOpenDetail:()=>{},onEditBusiness:()=>{},onConfirmPayment:()=>{},...componentOptions,
 });
 return renderToStaticMarkup(amountsVisible===undefined?worksheetElement:createElement(FinancialVisibilityContext.Provider,{value:{amountsVisible,preferenceReady:true,toggleAmountsVisible:()=>{},privateValue:value=>financialDisplayValue(value,amountsVisible),privateText:text=>amountsVisible?text:redactFinancialText(text)}},worksheetElement));
}

test('간결한 표는 소진·지난 날짜를 보존하고 다른 금액만 취소선과 실제 출금으로 표시한다',()=>{
 const history=[{day:1,amount:100000,title:'합성 A'},{day:5,amount:200000,title:'합성 B'},{day:8,amount:300000,title:'합성 C'}].flatMap(item=>['01','02','03'].map(month=>transaction(`${item.title}-${month}`,`2027-${month}-${String(item.day).padStart(2,'0')}`,item.amount,item.title)));
 const html=render(dataset([...history,transaction('spent','2027-04-02',100000,'합성 A'),transaction('partial','2027-04-06',80000,'합성 B')]));
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(item=>item[1]);
 assert.equal(rows.length,3);
 assert.deepEqual(rows.map(row=>row.match(/<time dateTime="([^"]+)"/i)![1]),['2027-04-02','2027-04-06','2027-04-08']);
 assert.match(rows[0],/class="cash-worksheet-amount">100,000<\/td>/);
 assert.equal((rows[0].match(/100,000/g)||[]).length,1);assert.doesNotMatch(rows[0],/<del|지급 완료/);
 assert.match(rows[0],/>출금 반영<\/span>/);
 assert.match(rows[1],/<del class="cash-worksheet-estimate-changed">[\s\S]*200,000<\/del>/);
 assert.match(rows[1],/class="cash-worksheet-actual">[\s\S]*80,000<\/span>/);
 assert.match(rows[1],/>출금 반영<\/span>/);assert.doesNotMatch(rows[1].match(/<td class="cash-worksheet-amount">([\s\S]*?)<\/td>/)![1],/120,000/);
 assert.match(rows[2],/class="cash-worksheet-amount">300,000<\/td>/);
 assert.match(rows[2],/>미반영<\/span>/);assert.doesNotMatch(rows[2],/<del/);
 assert.doesNotMatch(html,/전체 계획 예산|근거 보기|남은 차감 예산/);
 assert.match(html,/남은 지출 합계<\/strong><b>420,000/);
 assert.match(html,/지출 후 잔액<\/dt><dd class="">1,400,000/);
 assert.match(html,/잔액은 남은 예산만 차감/);
 assert.match(html,/계획 편집/);assert.match(html,/기간 전체 계획 · 3건/);
});

test('같은 계좌·상대방의 서로 다른 과목 계획을 기존 3열 안의 과목명으로 구분한다',()=>{
 const categories=[{id:'fees',name:'합성 수수료',group_name:'영업지출',is_internal:false,is_operating:true},{id:'salary',name:'합성 급여',group_name:'영업지출',is_internal:false,is_operating:true}];
 const history=['01','02','03'].flatMap(month=>categories.map((category,index)=>({...transaction(`${category.id}-${month}`,`2027-${month}-05`,(index+1)*100000,'합성 동일 상대방'),category_id:category.id})));
 const html=render(dataset(history,{categories})),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.equal((tbody.match(/<tr/g)||[]).length,2);
 assert.equal((tbody.match(/합성 동일 상대방/g)||[]).length,4);
 assert.match(tbody,/cash-worksheet-plan-category">합성 수수료/);assert.match(tbody,/cash-worksheet-plan-category">합성 급여/);
 assert.equal((html.match(/<th scope="col">/g)||[]).length,3);
 assert.match(html,/남은 지출 합계<\/strong><b>300,000/);
});

test('계획에 지정한 과목만 표시하며 메모의 내부 표식과 원장 과목은 노출·수정하지 않는다',()=>{
 const categoryId='00000000-0000-4000-8000-000000000001';
 const data=dataset([],{categories:[{id:categoryId,name:'합성 계획 과목',group_name:'영업지출',is_internal:false,is_operating:true}]});
 const edit:CashPlanEdit={id:'manual-category',business_id:'business',source_type:'manual',source_key:'manual-category',month:'2027-04',title:'합성 계획',account_id:'account',plan_date:'2027-04-15',amount:50000,memo:mergeCashPlanCategory('담당자 메모',categoryId),excluded:false,version:1,updated_at:'2027-04-12T00:00:00Z'};
 const before=JSON.stringify({data,edit}),html=render(data,'registered',[edit]);
 assert.match(html,/cash-worksheet-plan-category">합성 계획 과목/);assert.doesNotMatch(html,/cash-plan-category|담당자 메모/);
 assert.equal(JSON.stringify({data,edit}),before);
});

test('은행 조회로 표시해도 저장 원장에 연결된 실제 거래만 과목 수정을 제공한다',()=>{
 const saved=transaction('saved-actual','2027-04-06',60000,'합성 일회 출금');
 const provider={...bankActual(60000,'합성 일회 출금'),transaction_id:saved.id,source_details:{basic:'대여금'}};
 const data=dataset([saved],{bank_plan_actuals:[provider],bank_plan_coverage:[bankCoverage()]});
 const before=JSON.stringify(data),html=render(data,'estimated',[],{onEditActualCategory:()=>{}}),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/은행 조회/);assert.match(tbody,/합성 비용/);assert.match(tbody,/실제 거래 과목 수정/);assert.match(tbody,/>과목 수정<\/button>/);
 assert.doesNotMatch(tbody,/불러오기·분류|>대여금<|출금 확인/);
 assert.equal(JSON.stringify(data),before);
 const busy=render(data,'estimated',[],{onEditActualCategory:()=>{},saving:true});
 assert.match(busy,/<button[^>]*aria-label="[^"]*실제 거래 과목 수정"[^>]*disabled=""/);
});

test('원장 미적용 은행 출금은 직접 과목 변경 대신 해당 사업자의 불러오기·분류로 연결한다',()=>{
 const data=dataset([],{bank_plan_actuals:[bankActual(60000,'합성 미적용 출금')],bank_plan_coverage:[bankCoverage()]});
 const html=render(data,'estimated',[],{onEditActualCategory:()=>{}}),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/은행 조회/);assert.match(tbody,/href="\/upload\?biz=business"/);assert.match(tbody,/불러오기·분류/);
 assert.doesNotMatch(tbody,/<button|과목 수정|출금 확인/);assert.equal(data.transactions.length,0);
});

test('실제 과목 편집 중 공동 과목·금융 정보 변경 또는 저장 거래 삭제는 충돌로 보존한다',()=>{
 const original=transaction('saved-actual','2027-04-06',60000,'합성 일회 출금');
 assert.equal(cashPlanActualCategoryConflict(original,{...original}),false);
 assert.equal(cashPlanActualCategoryConflict(original,undefined),true);
 for(const patch of [{category_id:'other'},{is_internal:true},{manually_classified:true},{amount:65000},{account_id:'other-account'},{txn_date:'2027-04-07'},{transfer_fee_amount:500},{transfer_fee_category_id:'synthetic-fee-category'}])assert.equal(cashPlanActualCategoryConflict(original,{...original,...patch}),true);
 const split={...original,transfer_fee_amount:500,transfer_fee_category_id:'synthetic-fee-category'};
 assert.equal(cashPlanActualCategoryConflict(split,{...split,transfer_fee_amount:1000}),true);
 assert.equal(cashPlanActualCategoryConflict(split,{...split,transfer_fee_category_id:'other-fee-category'}),true);
});

test('실적을 연결하지 않은 직접·등록 항목은 화면에서 0원이나 지급 완료로 단정하지 않는다',()=>{
 const manual:CashPlanEdit={id:'manual',business_id:'business',source_type:'manual',source_key:'manual',month:'2027-04',title:'합성 수동 지출',account_id:'account',plan_date:'2027-04-05',amount:50000,memo:'합성 메모',excluded:false,version:1,updated_at:'2027-04-12T00:00:00Z'};
 const data=dataset([transaction('similar','2027-04-05',80000,'합성 등록 지출')],{recurring:[{id:'registered',business_id:'business',title:'합성 등록 지출',amount:80000,direction:'out',day:5,start_date:'2027-04-01',end_date:null,frequency:'monthly'}]});
 const html=render(data,'registered',[manual]);
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.equal((tbody.match(/>확인 필요<\/span>/g)||[]).length,2);
 assert.doesNotMatch(tbody,/<del|>미반영<\/span>|>출금 반영<\/span>|지급 완료/);
 assert.match(tbody,/class="cash-worksheet-amount">80,000<\/td>/);
 assert.match(tbody,/class="cash-worksheet-amount">50,000<\/td>/);
 assert.doesNotMatch(tbody,/cash-worksheet-memo|합성 메모/);
 assert.doesNotMatch(tbody,/통장 실적 자동 연결 없음|직접 추가 ·|등록 예정 ·/);
 assert.match(html,/남은 지출 합계<\/strong><b>50,000/);
 assert.match(html,/지출 후 잔액<\/dt><dd class="cash-plan-unknown">확인 필요/);
});

test('추정액보다 많이 출금되어도 실제액을 그대로 보여주고 잔액에서 다시 차감하지 않는다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 서비스'));
 const html=render(dataset([...history,transaction('over','2027-04-06',120000,'합성 서비스')]));
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/<del class="cash-worksheet-estimate-changed">[\s\S]*100,000<\/del>/);
 assert.match(tbody,/class="cash-worksheet-actual">[\s\S]*120,000<\/span>/);
 assert.match(tbody,/>출금 반영<\/span>/);
 assert.match(html,/남은 지출 합계<\/strong><b>0/);
 assert.match(html,/지출 후 잔액<\/dt><dd class="">1,880,000/);
});

test('명시적으로 납부 완료한 세금만 완료 표시하고 확인되지 않은 실제액을 만들지 않는다',()=>{
 const paid:CashPlanEdit={id:'paid-tax',business_id:'business',source_type:'manual',source_key:'paid-tax',month:'2027-04',title:'합성 세금',account_id:'account',plan_date:'2027-04-05',amount:250000,memo:'',excluded:false,payment_kind:'tax',payment_status:'paid',version:1,updated_at:'2027-04-12T00:00:00Z'};
 const html=render(dataset(),'estimated',[paid]);
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/>납부 완료<\/span>/);
 assert.match(tbody,/class="cash-worksheet-amount">250,000<\/td>/);
 assert.doesNotMatch(tbody,/<del|cash-worksheet-actual|>출금 반영<\/span>/);
 assert.match(html,/남은 지출 합계<\/strong><b>0/);
});

test('사업자별 크게보기 버튼을 제공하며 기존 네 칸 배치·3열 표·계획 편집을 중복 없이 유지한다',()=>{
 const base=dataset();
 const data={...base,businesses:[1,2,3,4].map(index=>({...base.businesses[0],id:`business-${index}`,name:`합성 사업자 ${index}`}))};
 const html=render(data);
 assert.match(html,/grid-template-columns:repeat\(4,minmax\(216px,1fr\)\)/);
 assert.equal((html.match(/<th scope="col">품목/g)||[]).length,4);
 assert.equal((html.match(/<th scope="col">금액/g)||[]).length,4);
 assert.equal((html.match(/<th scope="col">비고/g)||[]).length,4);
 assert.equal((html.match(/cash-worksheet-enlarge/g)||[]).length,4);
 for(const business of data.businesses){
  assert.match(html,new RegExp('aria-label="'+business.name+' 지출계획표 크게보기" aria-haspopup="dialog"'));
  assert.match(html,new RegExp('aria-label="'+business.name+' 계획 편집" aria-haspopup="dialog"'));
 }
 assert.doesNotMatch(html,/role="dialog"|cash-worksheet-dialog-body/);
});

test('미래 출금은 현재 실적으로 표시하지 않고 0원 반영은 추정액을 취소하지 않는다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-15`,100000,'합성 미래 서비스'));
 const html=render(dataset([...history,transaction('future','2027-04-15',100000,'합성 미래 서비스')]));
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/<time dateTime="2027-04-15"/i);
 assert.match(tbody,/class="cash-worksheet-amount">100,000<\/td>/);
 assert.match(tbody,/>미반영<\/span>/);
 assert.doesNotMatch(tbody,/<del|cash-worksheet-actual|>출금 반영<\/span>|지급 완료/);
 assert.match(html,/남은 지출 합계<\/strong><b>100,000/);
});

test('사용자가 제외한 추정 항목은 지급 이력 복원 표시에서도 제외하며 긴 비고는 표에서 숨긴다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 서비스'));
 const sourceKey=cashEstimateSourceKey(history[0]);
 const edit:CashPlanEdit={id:'edit',business_id:'business',source_type:'estimated',source_key:sourceKey,month:'2027-04',title:'합성 수정 계획',account_id:'account',plan_date:'2027-04-05',amount:100000,memo:'[clobe-card-bill:synthetic-company:synthetic-key]\n대체 계획 키: ["synthetic-source"]\n자동이체 확인\n담당자 메모',excluded:false,version:1,updated_at:'2027-04-12T00:00:00Z'};
 const data=dataset([...history,transaction('paid','2027-04-06',100000,'합성 서비스')]);
 const html=render(data,'estimated',[edit]);
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/합성 수정 계획/);
 assert.doesNotMatch(tbody,/cash-worksheet-memo|자동이체 확인|담당자 메모/);
 assert.doesNotMatch(tbody,/clobe-card-bill|synthetic-source|반복 출금 추정|동월 실적|클로브 카드 청구 반영/);
 const excludedHtml=render(data,'estimated',[{...edit,excluded:true}]);
 const excludedBody=excludedHtml.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(excludedBody,/cash-worksheet-actual-only-row/);
 assert.match(excludedBody,/합성 서비스/);
 assert.doesNotMatch(excludedBody,/합성 수정 계획|<button|출금 확인/);
 assert.match(excludedHtml,/남은 지출 합계<\/strong><b>0/);
});

test('직접 확인은 은행 반영 상태와 구분하며 큰 은행 실제액과 기존 취소선 표시를 보존한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 서비스'));
 const edit:CashPlanEdit={id:'confirmed',business_id:'business',source_type:'estimated',source_key:cashEstimateSourceKey(history[0]),month:'2027-04',title:'합성 확인 계획',account_id:'account',plan_date:'2027-04-05',amount:100000,memo:'계획 메모',excluded:false,confirmed_amount:60000,confirmed_date:'2027-04-06',confirmation_complete:true,confirmation_memo:'통장 직접 확인',version:1,updated_at:'2027-04-12T00:00:00Z'};
 const data=dataset([...history,transaction('actual','2027-04-06',80000,'합성 서비스')]);
 const html=render(data,'estimated',[edit]);
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/>확인 완료<\/span>/);assert.doesNotMatch(tbody,/>출금 반영<\/span>/);
 assert.match(tbody,/<del class="cash-worksheet-estimate-changed">[\s\S]*100,000<\/del>/);
 assert.match(tbody,/class="cash-worksheet-actual">[\s\S]*80,000<\/span>/);assert.doesNotMatch(tbody,/60,000/);
 assert.doesNotMatch(tbody,/계획 메모|통장 직접 확인/);assert.match(tbody,/출금 확인 수정/);
 assert.match(html,/남은 지출 합계<\/strong><b>0/);
 assert.match(html,/지출 후 잔액<\/dt><dd class="">1,920,000/);
 assert.match(html,/동기화한 은행 출금도 계획에 반영합니다/);
});

test('일부 확인·해제는 남은 금액과 자동 거래 상태를 다시 표시하며 세금은 전용 납부 확인을 유지한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,200000,'합성 서비스'));
 const edit:CashPlanEdit={id:'partial-confirmation',business_id:'business',source_type:'estimated',source_key:cashEstimateSourceKey(history[0]),month:'2027-04',title:'합성 일부 계획',account_id:'account',plan_date:'2027-04-05',amount:200000,memo:'',excluded:false,confirmed_amount:120000,confirmed_date:'2027-04-06',confirmation_complete:false,confirmation_memo:'일부 지급',version:1,updated_at:'2027-04-12T00:00:00Z'};
 const data=dataset([...history,transaction('actual','2027-04-06',80000,'합성 서비스')]);
 const html=render(data,'estimated',[edit]);
 assert.match(html,/>일부 확인<\/span>/);assert.doesNotMatch(html,/>확인 완료<\/span>/);
 assert.match(html,/남은 지출 합계<\/strong><b>80,000/);
 assert.match(html,/지출 후 잔액<\/dt><dd class="">1,840,000/);
 const cleared=render(data,'estimated',[{...edit,confirmed_amount:null,confirmed_date:null,confirmation_complete:false,confirmation_memo:''}]);
 assert.match(cleared,/>출금 반영<\/span>/);assert.doesNotMatch(cleared,/>일부 확인<\/span>|출금 확인 수정/);
 assert.match(cleared,/남은 지출 합계<\/strong><b>120,000/);
 const paid:CashPlanEdit={...edit,id:'tax',source_type:'manual',source_key:'tax',title:'합성 세금',payment_kind:'tax',payment_status:'paid',confirmed_amount:null,confirmed_date:null,confirmation_memo:''};
 const tax=render(dataset(),'estimated',[paid]);
 assert.match(tax,/>납부 완료<\/span>/);assert.doesNotMatch(tax,/aria-label="[^"]*합성 세금 출금 확인/);
});

test('원장에 아직 없는 은행 조회 출금도 실제 지급일을 표시하고 남은 계획일을 구분한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 서비스'));
 const data=dataset(history,{bank_plan_actuals:[bankActual(60000)],bank_plan_coverage:[bankCoverage()]});
 const html=render(data),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.equal(data.transactions.length,3);
 assert.match(tbody,/<time dateTime="2027-04-06">4월 6일<\/time>/i);
 assert.match(tbody,/남은 예정 <time dateTime="2027-04-05">4\/5<\/time> 40,000/i);
 assert.match(tbody,/<del class="cash-worksheet-estimate-changed">[\s\S]*100,000<\/del>/);
 assert.match(tbody,/class="cash-worksheet-actual">[\s\S]*60,000<\/span>/);
 assert.match(tbody,/title="[^"]*은행 조회[^\"]*">출금 반영<\/span>/);
 assert.doesNotMatch(tbody,/>확인 완료<\/span>|지급 완료|남은 예산|근거 보기/);
 assert.match(html,/남은 지출 합계<\/strong><b>40,000/);
});

test('은행 조회가 불완전하면 실제액을 보존하면서 확인 필요를 표시하고 직접 확인을 우선한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 서비스'));
 const data=dataset(history,{bank_plan_actuals:[bankActual(60000)],bank_plan_coverage:[bankCoverage({to:'2027-04-06',status:'confirmation-needed',reason:'합성 다음 페이지 조회 실패'})]});
 const html=render(data),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/class="cash-worksheet-actual">[\s\S]*60,000<\/span>/);
 assert.match(tbody,/title="통장 출금 조회가 일부이거나 최신 조회를 완료하지 못했습니다\.">확인 필요<\/span>/);
 assert.doesNotMatch(tbody,/>출금 반영<\/span>|>확인 완료<\/span>/);
 const edit:CashPlanEdit={id:'confirmed',business_id:'business',source_type:'estimated',source_key:cashEstimateSourceKey(history[0]),month:'2027-04',title:'합성 서비스',account_id:'account',plan_date:'2027-04-05',amount:100000,memo:'',excluded:false,confirmed_amount:60000,confirmed_date:'2027-04-06',confirmation_complete:true,confirmation_memo:'통장 확인',version:1,updated_at:'2027-04-12T04:00:00Z'};
 const confirmed=render(data,'estimated',[edit]);
 assert.match(confirmed,/title="사용자 출금 완료 확인">확인 완료<\/span>/);assert.doesNotMatch(confirmed,/통장 확인/);
 assert.match(confirmed,/남은 지출 합계<\/strong><b>0/);
});

test('날짜 미정 계획은 확인된 실제 지급일을 주 날짜로 보여주고 남은 월 예산은 날짜 미정으로 구분한다',()=>{
 const history=['01','02','03'].flatMap(month=>[transaction(`early-${month}`,`2027-${month}-02`,100000,'합성 서비스'),transaction(`late-${month}`,`2027-${month}-15`,100000,'합성 서비스')]);
 const html=render(dataset([...history,transaction('actual','2027-04-02',60000,'합성 서비스')]));
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/<time dateTime="2027-04-02">4월 2일<\/time> <span>합성 서비스<\/span>/i);
 assert.match(tbody,/cash-worksheet-actual-date-badge">실제 출금/);
 assert.match(tbody,/남은 월예산 140,000 <span>· 일자 미정/);
 assert.equal((tbody.match(/<time /g)||[]).length,1);
 assert.doesNotMatch(tbody,/cash-worksheet-undated|class="cash-worksheet-payment-date"/);
 assert.doesNotMatch(tbody,/cash-worksheet-payment-dates|실제 지급|예정 4\/2/);
 assert.match(html,/남은 지출 합계<\/strong><b>140,000/);
});

test('여러 실제 지급일은 날짜별 행으로 나누고 다른 출금과 날짜순 정렬하며 남은 예정은 한 번만 표시한다',()=>{
 const history=['01','02','03'].flatMap(month=>[transaction(`early-${month}`,`2027-${month}-02`,100000,'합성 서비스'),transaction(`late-${month}`,`2027-${month}-15`,100000,'합성 서비스')]);
 const html=render(dataset([...history,transaction('first','2027-04-02',30000,'합성 서비스'),transaction('same-day','2027-04-02',20000,'합성 서비스'),transaction('second','2027-04-10',40000,'합성 서비스'),transaction('between','2027-04-06',12000,'합성 별도 출금')]));
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map(item=>({attributes:item[1],content:item[2]}));
 assert.equal(rows.length,4);
 assert.deepEqual(rows.slice(0,3).map(row=>row.content.match(/<time dateTime="([^"]+)"/i)![1]),['2027-04-02','2027-04-06','2027-04-10']);
 assert.match(rows[0].attributes,/cash-worksheet-dated-payment-row/);
 assert.match(rows[1].attributes,/cash-worksheet-actual-only-row/);
 assert.match(rows[2].attributes,/cash-worksheet-dated-payment-row/);
 assert.match(rows[0].content,/cash-worksheet-amount">50,000<\/td>/);
 assert.match(rows[2].content,/cash-worksheet-amount">40,000<\/td>/);
 assert.match(rows[3].attributes,/cash-worksheet-planned-remainder-row/);
 assert.match(rows[3].content,/남은 예정 · 일자 미정/);
 assert.match(rows[3].content,/cash-worksheet-amount">110,000<\/td>/);
 assert.match(rows[3].content,/>예정<\/span>/);
 assert.equal((tbody.match(/cash-worksheet-confirm-button/g)||[]).length,1);
 assert.doesNotMatch(tbody,/cash-worksheet-payment-dates|외 1일|<del|200,000|90,000/);
 assert.match(html,/남은 지출 합계<\/strong><b>110,000/);
});

test('12월 2일·4일 같은 품목의 실제 출금을 날짜별로 보이고 월 예산·잔여액·달력 및 금액 숨김을 유지한다',()=>{
 const selected={from:'2027-12-01',to:'2027-12-31'},now='2027-12-04';
 const history=['09','10','11'].flatMap(month=>[
  transaction(`month-first-${month}`,`2027-${month}-02`,100000,'합성 월 운영비'),
  transaction(`month-later-${month}`,`2027-${month}-15`,100000,'합성 월 운영비'),
 ]);
 const data=dataset([...history,transaction('dec-first','2027-12-02',27000,'합성 월 운영비'),transaction('dec-later','2027-12-04',41000,'합성 월 운영비')],{
  accounts:[{id:'account',business_id:'business',name:'합성 계좌',bank:'합성 은행',masked_number:'0001',opening_balance:2000000,opening_balance_date:'2027-11-30'}],
 });
 const editable=buildEditableCashPlan(data,selected,now,[]);
 const worksheet=buildCashPlanWorksheetModel({data,editable,basis:'estimated',range:selected,asOf:now});
 const funding=buildAccountFunding(editable.plan.businesses,new Map(editable.estimates.businesses.map(item=>[item.business.id,item])),'estimated');
 const calendarInput={data,items:editable.items,funding,range:selected,asOf:now,basis:'estimated' as const};
 const calendar=buildCashCalendarModel(calendarInput),before=JSON.stringify({data,editable,worksheet,calendarInput});
 const html=render(data,'estimated',[],{range:selected,asOf:now});
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map(item=>({attributes:item[1],content:item[2]}));
 assert.equal(rows.length,3);
 assert.deepEqual(rows.slice(0,2).map(row=>row.content.match(/<time dateTime="([^"]+)"/i)![1]),['2027-12-02','2027-12-04']);
 assert.match(rows[0].content,/cash-worksheet-amount">27,000<\/td>/);
 assert.match(rows[1].content,/cash-worksheet-amount">41,000<\/td>/);
 for(const row of rows.slice(0,2))assert.match(row.content,/cash-worksheet-actual-date-badge">실제 출금/);
 assert.match(rows[2].attributes,/cash-worksheet-planned-remainder-row/);
 assert.match(rows[2].content,/cash-worksheet-amount">132,000<\/td>/);
 assert.doesNotMatch(tbody,/cash-worksheet-payment-dates|외 1일|<del|68,000|200,000/);
 assert.match(html,/남은 지출 합계<\/strong><b>132,000/);
 assert.deepEqual(worksheet.businesses[0].rows.map(row=>[row.originalAmount,row.recordedAmount,row.remainingAmount]),[[200000,68000,132000]]);
 assert.deepEqual(calendar.days.filter(day=>day.actualExpenses>0).map(day=>[day.date,day.actualExpenses]),[['2027-12-02',27000],['2027-12-04',41000]]);
 assert.equal(calendar.actualExpenses,68000);assert.equal(calendar.plannedExpenses,132000);
 const hidden=render(data,'estimated',[],{range:selected,asOf:now,amountsVisible:false});
 assert.equal((hidden.match(/cash-worksheet-dated-payment-row/g)||[]).length,2);
 assert.match(hidden,/<time dateTime="2027-12-04">12월 4일<\/time>/i);
 assert.doesNotMatch(hidden,/27,000|41,000|68,000|132,000|200,000/);
 assert.match(hidden,/data-financial-masked="true"/);
 assert.equal(JSON.stringify({data,editable,worksheet,calendarInput}),before);
 assert.deepEqual(buildCashCalendarModel(calendarInput),calendar);
});

test('여러 실제 지급일의 은행 조회가 불완전하면 일별 출금은 보존하고 계획 확인 경고를 남은 예정에 한 번 표시한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 서비스'));
 const first={...bankActual(30000),external_transaction_id:'synthetic-first',txn_date:'2027-04-02'};
 const second={...bankActual(40000),external_transaction_id:'synthetic-second',txn_date:'2027-04-10'};
 const data=dataset(history,{bank_plan_actuals:[first,second],bank_plan_coverage:[bankCoverage({to:'2027-04-10',status:'confirmation-needed',reason:'합성 다음 페이지 조회 실패'})]});
 const html=render(data),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map(item=>({attributes:item[1],content:item[2]}));
 const actuals=rows.filter(row=>row.attributes.includes('cash-worksheet-dated-payment-row'));
 const remaining=rows.find(row=>row.attributes.includes('cash-worksheet-planned-remainder-row'))!;
 assert.equal(actuals.length,2);
 assert.deepEqual(actuals.map(row=>row.content.match(/<time dateTime="([^"]+)"/i)![1]),['2027-04-02','2027-04-10']);
 assert.match(actuals[0].content,/cash-worksheet-amount">30,000<\/td>/);
 assert.match(actuals[1].content,/cash-worksheet-amount">40,000<\/td>/);
 for(const row of actuals)assert.match(row.content,/>출금 반영<\/span>/);
 assert.equal((tbody.match(/>확인 필요<\/span>/g)||[]).length,1);
 assert.match(remaining.content,/cash-worksheet-payment-confirmation-needed" title="통장 출금 조회가 일부이거나 최신 조회를 완료하지 못했습니다\.">확인 필요<\/span>/);
 assert.match(remaining.content,/>예정<\/span>/);assert.match(remaining.content,/cash-worksheet-amount">30,000<\/td>/);
 assert.match(html,/남은 지출 합계<\/strong><b>30,000/);
 const coveredData=dataset(history,{bank_plan_actuals:[{...first,amount:60000},second],bank_plan_coverage:data.bank_plan_coverage});
 const coveredEditable=buildEditableCashPlan(coveredData,range,asOf,[]);
 const coveredModel=buildCashPlanWorksheetModel({data:coveredData,editable:coveredEditable,basis:'estimated',range,asOf});
 assert.equal(coveredModel.businesses[0].rows[0].status,'spent');
 assert.ok(coveredModel.businesses[0].rows[0].reconciliationReason);
 const coveredBudget=render(coveredData);
 const paidBody=coveredBudget.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const paidRows=[...paidBody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(item=>item[1]);
 assert.equal(paidRows.length,2);assert.doesNotMatch(paidBody,/cash-worksheet-planned-remainder-row/);
 assert.doesNotMatch(paidBody,/>확인 필요<\/span>|cash-worksheet-payment-confirmation-needed/);
 assert.equal((paidBody.match(/>출금 반영<\/span>/g)||[]).length,2);
 const overBudget=render(dataset(history,{bank_plan_actuals:[{...first,amount:70000},second],bank_plan_coverage:data.bank_plan_coverage}));
 const overBody=overBudget.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.doesNotMatch(overBody,/cash-worksheet-planned-remainder-row/);
 assert.equal((overBody.match(/>예산 초과<\/span>/g)||[]).length,1);
 assert.match(overBody,/cash-worksheet-payment-over-budget" title="통장 출금 조회가 일부이거나 최신 조회를 완료하지 못했습니다\.">예산 초과<\/span>/);
});

test('여러 실제 지급일의 사용자 완료·일부 확인 상태와 설명은 원래 월 계획 기준으로 한 번만 표시한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,200000,'합성 확인 분할'));
 const data=dataset([...history,transaction('first','2027-04-02',30000,'합성 확인 분할'),transaction('second','2027-04-10',40000,'합성 확인 분할')]);
 for(const complete of [false,true]){
  const saved:CashPlanEdit={id:'confirmed-split',business_id:'business',source_type:'estimated',source_key:cashEstimateSourceKey(history[0]),month:'2027-04',title:'합성 확인 분할',account_id:'account',plan_date:'2027-04-05',amount:200000,memo:'',excluded:false,confirmed_amount:70000,confirmed_date:'2027-04-10',confirmation_complete:complete,confirmation_memo:'확인 메모',version:1,updated_at:'2027-04-12T00:00:00Z'};
  const html=render(data,'estimated',[saved]),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
  const rows=[...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map(item=>({attributes:item[1],content:item[2]}));
  const status=complete?'confirmed':'confirmed-partial',label=complete?'확인 완료':'일부 확인',reason=complete?'사용자 출금 완료 확인':'사용자 출금 확인';
  const statusRow=complete?rows[0]:rows.find(row=>row.attributes.includes('cash-worksheet-planned-remainder-row'))!;
  assert.equal(rows.filter(row=>row.attributes.includes('cash-worksheet-dated-payment-row')).length,2);
  assert.equal((tbody.match(/>출금 반영<\/span>/g)||[]).length,2);
  assert.equal((tbody.match(new RegExp('>'+label+'<\\/span>','g'))||[]).length,1);
  assert.match(statusRow.content,new RegExp('cash-worksheet-payment-'+status+'" title="'+reason+'">'+label+'<\\/span>'));
  assert.equal((tbody.match(/>수정<\/button>/g)||[]).length,1);
  assert.match(html,new RegExp('남은 지출 합계<\\/strong><b>'+(complete?'0':'130,000')));
  assert.doesNotMatch(tbody,/200,000|70,000|확인 메모/);
  const hidden=render(data,'estimated',[saved],{amountsVisible:false});
  assert.match(hidden,new RegExp('title="'+reason+'">'+label+'<\\/span>'));
  assert.doesNotMatch(hidden,/30,000|40,000|70,000|130,000|200,000/);
 }
});

test('직접 확인만 있는 계획에는 실제 통장 지급일 목록을 만들지 않는다',()=>{
 const manual:CashPlanEdit={id:'manual-confirmed',business_id:'business',source_type:'manual',source_key:'manual-confirmed',month:'2027-04',title:'합성 직접 확인',account_id:'account',plan_date:null,amount:100000,memo:'',excluded:false,confirmed_amount:60000,confirmed_date:'2027-04-02',confirmation_complete:false,confirmation_memo:'',version:1,updated_at:'2027-04-12T04:00:00Z'};
 const html=render(dataset(),'estimated',[manual]),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.doesNotMatch(tbody,/cash-worksheet-payment-date|실제 지급|<time/);
 assert.match(tbody,/>일부 확인<\/span>/);
 assert.match(html,/남은 지출 합계<\/strong><b>40,000/);
});

test('날짜 미정 11월 2일 실제 출금이 5일·6일 예정 항목보다 먼저 나타나며 3열과 합계를 유지한다',()=>{
 const months=['08','09','10'];
 const history=months.flatMap(month=>[
  transaction(`variable-a-${month}`,`2027-${month}-02`,100000,'합성 다회 결제'),transaction(`variable-b-${month}`,`2027-${month}-15`,100000,'합성 다회 결제'),
  transaction(`fixed-a-${month}`,`2027-${month}-05`,50000,'합성 보험 A'),transaction(`fixed-b-${month}`,`2027-${month}-06`,30000,'합성 보험 B'),
 ]);
 const base=dataset([...history,transaction('actual-a','2027-11-02',30000,'합성 다회 결제'),transaction('actual-b','2027-11-02',40000,'합성 다회 결제')]);
 const data={...base,accounts:base.accounts.map(account=>({...account,opening_balance_date:'2027-10-31'}))};
 const html=render(data,'estimated',[],{range:{from:'2027-11-01',to:'2027-11-30'},asOf:'2027-11-03'});
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(item=>item[1]);
 assert.equal(rows.length,3);
 assert.deepEqual(rows.map(row=>row.match(/<time dateTime="([^"]+)"/i)![1]),['2027-11-02','2027-11-05','2027-11-06']);
 assert.match(rows[0],/합성 다회 결제<\/span>[\s\S]*<span class="cash-worksheet-actual-date-badge">실제 출금/);
 assert.match(rows[0],/cash-worksheet-actual">[\s\S]*70,000<\/span>/);
 assert.match(rows[0],/남은 월예산 130,000 <span>· 일자 미정/);
 assert.doesNotMatch(rows[0],/cash-worksheet-undated|2027-11-15|04\/01/);
 assert.equal((rows[0].match(/<time /g)||[]).length,1);
 assert.equal((rows[0].match(/<td /g)||[]).length,2);
 assert.equal((html.match(/남은 지출 합계<\/strong><b>210,000/g)||[]).length,1);
 assert.match(html,/지출 후 잔액<\/dt><dd class="">1,720,000/);
});

test('수동 확인액이 통장 실적보다 크면 확인 행은 유지하고 실제 출금은 별도 날짜 행으로 한 번 표시한다',()=>{
 const history=['01','02','03'].flatMap(month=>[transaction(`early-${month}`,`2027-${month}-02`,100000,'합성 서비스'),transaction(`late-${month}`,`2027-${month}-15`,100000,'합성 서비스')]);
 const saved:CashPlanEdit={id:'confirmed-undated',business_id:'business',source_type:'estimated',source_key:cashEstimateSourceKey(history[0]),month:'2027-04',title:'합성 서비스',account_id:'account',plan_date:null,amount:200000,memo:'',excluded:false,confirmed_amount:90000,confirmed_date:'2027-04-08',confirmation_complete:false,confirmation_memo:'',version:1,updated_at:'2027-04-12T04:00:00Z'};
 const html=render(dataset([...history,transaction('actual','2027-04-02',60000,'합성 서비스')]),'estimated',[saved]);
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map(item=>({attributes:item[1],content:item[2]}));
 assert.equal(rows.length,2);assert.match(rows[0].attributes,/cash-worksheet-actual-only-row/);
 assert.match(rows[0].content,/<time dateTime="2027-04-02">4월 2일<\/time>/i);
 assert.match(rows[0].content,/cash-worksheet-amount">60,000<\/td>/);
 assert.doesNotMatch(rows[0].content,/<button|출금 확인/);
 assert.match(rows[1].content,/cash-worksheet-undated">04\/01 ~ 04\/30/);
 assert.doesNotMatch(rows[1].content,/cash-worksheet-actual-date-badge|cash-worksheet-remaining-month-budget|<time|60,000|2027-04-08/);
 assert.equal((tbody.match(/60,000/g)||[]).length,1);
 assert.match(html,/기간 전체 계획 · 1건 · 별도 실제 1건/);
 assert.match(html,/남은 지출 합계<\/strong><b>110,000/);
});

test('지정 계획의 조기·지연 실제 출금을 실제 날짜순으로 표시하고 소진한 예정액은 다시 더하지 않는다',()=>{
 const history=['01','02','03'].flatMap(month=>[
  transaction(`early-${month}`,`2027-${month}-15`,100000,'합성 조기 지급'),
  transaction(`late-${month}`,`2027-${month}-01`,200000,'합성 지연 지급'),
  transaction(`pending-${month}`,`2027-${month}-05`,50000,'합성 미지급'),
 ]);
 const html=render(dataset([...history,transaction('early-actual','2027-04-02',100000,'합성 조기 지급'),transaction('late-actual','2027-04-10',200000,'합성 지연 지급')]));
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(item=>item[1]);
 assert.deepEqual(rows.map(row=>row.match(/<time dateTime="([^"]+)"/i)![1]),['2027-04-02','2027-04-05','2027-04-10']);
 assert.match(rows[0],/합성 조기 지급<\/span>[\s\S]*<span class="cash-worksheet-actual-date-badge">실제 출금/);
 assert.match(rows[2],/합성 지연 지급<\/span>[\s\S]*<span class="cash-worksheet-actual-date-badge">실제 출금/);
 assert.doesNotMatch(rows[0]+rows[2],/남은 예정|cash-worksheet-payment-date|2027-04-15|2027-04-01/);
 assert.equal((rows[0].match(/<time /g)||[]).length,1);assert.equal((rows[2].match(/<time /g)||[]).length,1);
 assert.match(html,/남은 지출 합계<\/strong><b>50,000/);
});

test('지정일 일부 출금은 실제 계좌와 날짜를 우선하고 남은 예정의 원래 일자·다른 계좌를 함께 표시한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-15`,100000,'합성 서비스'));
 const base=dataset([...history,transaction('actual','2027-04-02',40000,'합성 서비스')]);
 const data={...base,accounts:[...base.accounts,{...base.accounts[0],id:'destination',name:'새 계획 계좌',opening_balance:0}]};
 const saved:CashPlanEdit={id:'moved-plan',business_id:'business',source_type:'estimated',source_key:cashEstimateSourceKey(history[0]),month:'2027-04',title:'합성 서비스',account_id:'destination',plan_date:'2027-04-15',amount:100000,memo:'',excluded:false,version:1,updated_at:'2027-04-12T04:00:00Z'};
 const html=render(data,'estimated',[saved]),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/<time dateTime="2027-04-02">4월 2일<\/time>/i);
 assert.match(tbody,/cash-worksheet-actual-date-badge">실제 출금/);
 assert.match(tbody,/남은 예정 <time dateTime="2027-04-15">4\/15<\/time> 60,000<small>예정 계좌 새 계획 계좌<\/small>/i);
 assert.match(tbody,/class="cash-worksheet-source">합성 계좌<\/span>/);
 assert.doesNotMatch(tbody,/class="cash-worksheet-source">새 계획 계좌/);
 assert.match(html,/남은 지출 합계<\/strong><b>60,000/);
});

test('계획일과 실제 지급일이 같아도 실제 배지를 붙이고 단일 지급일은 한 번만 표시한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 동일일 지급'));
 const html=render(dataset([...history,transaction('actual','2027-04-05',100000,'합성 동일일 지급')])),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.equal((tbody.match(/<time /g)||[]).length,1);
 assert.match(tbody,/<time dateTime="2027-04-05">4월 5일<\/time>/i);
 assert.match(tbody,/cash-worksheet-actual-date-badge">실제 출금/);
 assert.doesNotMatch(tbody,/cash-worksheet-payment-date|남은 예정/);
 assert.match(html,/남은 지출 합계<\/strong><b>0/);
});

test('지정 계획의 복수 실제 지급일은 각각 날짜별 행으로 보이고 남은 예정만 원래 계획일에 표시한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-15`,100000,'합성 분할 지급'));
 const html=render(dataset([...history,transaction('second','2027-04-10',30000,'합성 분할 지급'),transaction('first','2027-04-02',40000,'합성 분할 지급')]));
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map(item=>({attributes:item[1],content:item[2]}));
 assert.equal(rows.length,3);
 assert.deepEqual(rows.map(row=>row.content.match(/<time dateTime="([^"]+)"/i)![1]),['2027-04-02','2027-04-10','2027-04-15']);
 assert.match(rows[0].content,/cash-worksheet-amount">40,000<\/td>/);
 assert.match(rows[1].content,/cash-worksheet-amount">30,000<\/td>/);
 assert.match(rows[2].attributes,/cash-worksheet-planned-remainder-row/);
 assert.match(rows[2].content,/cash-worksheet-amount">30,000<\/td>/);
 assert.match(rows[2].content,/>예정<\/span>/);
 assert.equal((tbody.match(/cash-worksheet-confirm-button/g)||[]).length,1);
 assert.doesNotMatch(tbody,/cash-worksheet-payment-dates|외 1일|<del|100,000|70,000/);
 assert.match(html,/남은 지출 합계<\/strong><b>30,000/);
});

test('여러 날 완납한 계획은 일자별 실제액만 남기고 예정 행과 원래 월 예산을 중복 표시하지 않는다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-15`,100000,'합성 완납'));
 const html=render(dataset([...history,transaction('first','2027-04-02',40000,'합성 완납'),transaction('last','2027-04-10',60000,'합성 완납')]));
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.equal((tbody.match(/cash-worksheet-dated-payment-row/g)||[]).length,2);
 assert.match(tbody,/cash-worksheet-amount">40,000<\/td>/);
 assert.match(tbody,/cash-worksheet-amount">60,000<\/td>/);
 assert.equal((tbody.match(/cash-worksheet-confirm-button/g)||[]).length,1);
 assert.doesNotMatch(tbody,/cash-worksheet-planned-remainder-row|100,000|2027-04-15|<del/);
 assert.match(html,/남은 지출 합계<\/strong><b>0/);
});

test('여러 실제 지급일의 반환은 일별 총출금을 유지하며 월 순지출·반환 안내와 수정 버튼을 한 번만 표시한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`return-history-${month}`,`2027-${month}-05`,150000,'합성 반환 분할'));
 const data=dataset([...history,transaction('first','2027-04-06',80000,'합성 반환 분할'),transaction('second','2027-04-09',100000,'합성 반환 분할')]);
 const editable=buildEditableCashPlan(data,range,asOf,[]),item=editable.items.find(row=>row.title==='합성 반환 분할')!;
 const {action,...change}=cashPlanPaymentConfirmationChange(item,{amount:180000,date:'2027-04-09',complete:true,memo:'합성 반환 확인',returnedAmount:63000,returnedDate:'2027-04-10'});
 assert.equal(action,'payment_confirmation');
 const saved:CashPlanEdit={...change,version:1,updated_at:'2027-04-12T00:00:00Z'};
 const html=render(data,'estimated',[saved]),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.equal((tbody.match(/cash-worksheet-dated-payment-row/g)||[]).length,2);
 assert.match(tbody,/cash-worksheet-amount">80,000/);assert.match(tbody,/cash-worksheet-amount">100,000/);
 assert.equal((tbody.match(/월 순지출 117,000/g)||[]).length,1);
 assert.equal((tbody.match(/반환 63,000/g)||[]).length,1);
 assert.equal((tbody.match(/>수정<\/button>/g)||[]).length,1);
 assert.doesNotMatch(tbody,/cash-worksheet-planned-remainder-row|cash-worksheet-actual-only-row|<del/);
 assert.match(html,/남은 지출 합계<\/strong><b>0/);
 const hidden=render(data,'estimated',[saved],{amountsVisible:false});
 assert.doesNotMatch(hidden,/80,000|100,000|117,000|63,000/);
});

test('계획 없는 실제 출금은 날짜순 읽기 전용 행으로 추가하고 예정 금액과 합계는 유지한다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 예정 서비스'));
 const data=dataset([...history,transaction('one-off','2027-04-02',25000,'합성 일회 출금'),transaction('late-one-off','2027-04-10',35000,'합성 다른 출금')]);
 const html=render(data),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(item=>item[1]);
 assert.equal(rows.length,3);
 assert.deepEqual(rows.map(row=>row.match(/<time dateTime="([^"]+)"/i)![1]),['2027-04-02','2027-04-05','2027-04-10']);
 for(const row of [rows[0],rows[2]]){
  assert.match(row,/cash-worksheet-actual-date-badge">실제 출금/);
  assert.match(row,/cash-worksheet-source">합성 계좌/);
  assert.match(row,/통장 거래/);
  assert.doesNotMatch(row,/<button|<del|출금 확인|계획 편집|남은 예정|남은 월예산/);
  assert.equal((row.match(/<td /g)||[]).length,2);
 }
 assert.match(rows[0],/cash-worksheet-amount">25,000<\/td>/);
 assert.match(rows[2],/cash-worksheet-amount">35,000<\/td>/);
 assert.match(html,/기간 전체 계획 · 1건 · 별도 실제 2건/);
 assert.match(html,/남은 지출 합계<\/strong><b>100,000/);
});

test('계획 외 내부 자금이동도 통장 출금으로 보이되 비용 계획으로 추가하거나 확인 버튼을 만들지 않는다',()=>{
 const actual={...transaction('transfer','2027-04-02',250000,'합성 계좌 이동'),category_id:'transfer',is_internal:true};
 const data=dataset([actual],{categories:[{id:'transfer',name:'계좌간이체',group_name:'내부이동',is_internal:true,is_operating:false}]});
 const html=render(data),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/cash-worksheet-actual-only-row/);
 assert.match(tbody,/내부 자금 이동/);assert.match(tbody,/계좌간이체/);
 assert.doesNotMatch(tbody,/<button|출금 확인|남은 예정|남은 월예산|영업비용/);
 assert.match(html,/기간 전체 계획 · 0건 · 별도 실제 1건/);
 assert.match(html,/남은 지출 합계<\/strong><b>0/);
});

test('수동 완료된 지급일 뒤에 적은 실제 출금이 있어도 원본 실제일·금액을 별도 표시하고 예정액을 부활시키지 않는다',()=>{
 const history=['01','02','03'].map(month=>transaction(`history-${month}`,`2027-${month}-05`,100000,'합성 완료 확인'));
 const saved:CashPlanEdit={id:'confirmed-plan',business_id:'business',source_type:'estimated',source_key:cashEstimateSourceKey(history[0]),month:'2027-04',title:'합성 완료 확인',account_id:'account',plan_date:'2027-04-05',amount:100000,memo:'',excluded:false,confirmed_amount:90000,confirmed_date:'2027-04-05',confirmation_complete:true,confirmation_memo:'',version:1,updated_at:'2027-04-12T04:00:00Z'};
 const html=render(dataset([...history,transaction('late-small-actual','2027-04-10',4000,'합성 완료 확인')]),'estimated',[saved]);
 const tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 const rows=[...tbody.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)].map(item=>({attributes:item[1],content:item[2]}));
 assert.equal(rows.length,2);
 assert.match(rows[0].content,/<time dateTime="2027-04-05">4월 5일<\/time>/i);
 assert.match(rows[0].content,/>확인 완료<\/span>/);
 assert.doesNotMatch(rows[0].content,/cash-worksheet-payment-dates|cash-worksheet-actual-date-badge|2027-04-10|4,000|남은 예정/);
 assert.match(rows[1].attributes,/cash-worksheet-actual-only-row/);
 assert.match(rows[1].content,/<time dateTime="2027-04-10">4월 10일<\/time>/i);
 assert.match(rows[1].content,/cash-worksheet-amount">4,000<\/td>/);
 assert.doesNotMatch(rows[1].content,/<button|출금 확인|확인 완료|90,000/);
 assert.equal((tbody.match(/4,000/g)||[]).length,1);
 assert.match(html,/기간 전체 계획 · 1건 · 별도 실제 1건/);
 assert.match(html,/남은 지출 합계<\/strong><b>0/);
});


test('명시적 반환은 순지출·출금·반환을 구분하고 원래 실제 출금 행을 중복 표시하지 않는다',()=>{
 const history=['01','02','03'].map(month=>transaction('return-history-'+month,'2027-'+month+'-05',150000,'합성 반환 서비스'));
 const data=dataset([...history,transaction('returned-gross','2027-04-06',180000,'합성 반환 서비스')]);
 const editable=buildEditableCashPlan(data,range,asOf,[]),item=editable.items.find(row=>row.title==='합성 반환 서비스')!;
 const before=JSON.stringify(data);
 for(const returnedAmount of [63000,180000]){
  const {action,...change}=cashPlanPaymentConfirmationChange(item,{amount:180000,date:'2027-04-06',complete:true,memo:'합성 반환 확인',returnedAmount,returnedDate:'2027-04-08'});
  assert.equal(action,'payment_confirmation');
  const edit:CashPlanEdit={...change,version:1,updated_at:'2027-04-12T00:00:00Z'};
  const html=render(data,'estimated',[edit]),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
  assert.match(tbody,/cash-worksheet-net-label">순지출/);assert.match(tbody,new RegExp('<strong>'+(180000-returnedAmount).toLocaleString('ko-KR')+'<\\/strong>'));
  assert.match(tbody,/출금 180,000/);assert.match(tbody,new RegExp('반환 '+returnedAmount.toLocaleString('ko-KR')));
  assert.match(tbody,/dateTime="2027-04-06"/);assert.doesNotMatch(tbody,/cash-worksheet-actual-only-row|cash-plan-return/);
  assert.equal((tbody.match(/<tr/g)||[]).length,1);assert.match(html,/남은 지출 합계<\/strong><b>0/);
 }
 assert.equal(JSON.stringify(data),before);
});


test('기간 예산의 반환 표시는 선택 기간의 출금만 사용하고 범위 밖 확인 총액을 다시 더하지 않는다',()=>{
 const history=['01','02','03'].flatMap(month=>[transaction('return-early-'+month,'2027-'+month+'-02',100000,'합성 기간 반환'),transaction('return-late-'+month,'2027-'+month+'-15',100000,'합성 기간 반환')]);
 const data=dataset([...history,transaction('return-before','2027-04-02',60000,'합성 기간 반환'),transaction('return-within','2027-04-10',30000,'합성 기간 반환')]);
 const item=buildEditableCashPlan(data,range,asOf,[]).items.find(row=>row.title==='합성 기간 반환')!;
 assert.equal(item.date,null);
 const {action,...change}=cashPlanPaymentConfirmationChange(item,{amount:90000,date:'2027-04-08',complete:false,returnedAmount:20000,returnedDate:'2027-04-10'});
 assert.equal(action,'payment_confirmation');
 const saved:CashPlanEdit={...change,version:1,updated_at:'2027-04-12T00:00:00Z'};
 const html=render(data,'estimated',[saved],{range:{from:'2027-04-09',to:'2027-04-12'}}),tbody=html.match(/<tbody>([\s\S]*?)<\/tbody>/)![1];
 assert.match(tbody,/cash-worksheet-net-label">순지출<\/span><strong>10,000<\/strong>/);assert.match(tbody,/출금 30,000/);assert.match(tbody,/반환 20,000/);assert.doesNotMatch(tbody,/90,000|70,000/);
 const outside=render(data,'estimated',[saved],{range:{from:'2027-04-11',to:'2027-04-12'}});
 assert.doesNotMatch(outside,/cash-worksheet-net-label|cash-worksheet-returned/);
});
