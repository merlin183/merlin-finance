import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import Module from 'node:module';
import {createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {register} from 'tsx/cjs/api';

const require=createRequire(import.meta.url),originalLoad=Module._load,previousCss=require.extensions['.css'];
const unregister=require.extensions['.tsx']?()=>{}:register();
const shell=({children})=>h('div',null,children);
let views,bank,privacy,visibility;
try{
 require.extensions['.css']=()=>{};
 Module._load=function(name,parent,isMain){
  if(name.includes('components/ui/dialog'))return {Dialog:({open,children})=>open?h('div',null,children):null,DialogContent:({children})=>h('div',{role:'dialog'},children),DialogHeader:shell,DialogTitle:({children})=>h('h2',null,children),DialogDescription:({children})=>h('p',null,children)};
  if(name==='next/navigation')return {useRouter:()=>({push(){}})};
  return originalLoad.call(this,name,parent,isMain);
 };
 views=require('../components/finance/incentive-report.tsx');
 bank=require('../components/finance/incentive-bank-review.tsx');
 privacy=require('../components/finance/financial-visibility.tsx');
 visibility=require('../lib/finance/financial-visibility.ts');
}finally{
 Module._load=originalLoad;unregister();
 if(previousCss)require.extensions['.css']=previousCss;else delete require.extensions['.css'];
}
const period=()=>({id:'synthetic-period',label:'합성 정산 기간',from:'2028-01-01',to:'2028-02-29',paymentDueDate:'2028-03-10',basisBps:7000,teamBps:1000,
 people:[{id:'person-a',label:'합성 구성원 A',personalBps:1000,monthlySalary:123456},{id:'person-b',label:'합성 구성원 B',personalBps:0}],
 rows:[{id:'source-a',from:'2028-01-01',to:'2028-01-31',revenue:'1100000',revenueBasis:{kind:'gross-vat-inclusive',vatBps:1000},eligibleCosts:400000,status:'draft',source:'합성 원본 912,345원',note:'합성 확인 678,901원'}],
});
function render(Component,props,visible=true){
 const value={amountsVisible:visible,preferenceReady:true,toggleAmountsVisible(){},privateValue:value=>visibility.financialDisplayValue(value,visible),privateText:text=>visible?text:visibility.redactFinancialText(text)};
 return renderToStaticMarkup(h(privacy.FinancialVisibilityContext.Provider,{value},h(Component,props)));
}

test('정산 화면은 귀속 매출과 비용·Q·P, 개인 재원과 미정 팀 배분을 구분한다',()=>{
 const input=period(),before=JSON.stringify(input),html=render(views.IncentivePeriodReport,{period:input});
 for(const text of ['귀속 매출','인정 비용','차감 후 이익','배분 기준액','1,000,000','400,000','600,000','420,000','42,000','123,456','미정','초안 포함','미입력 기간: 2028-02-01 ~ 2028-02-29'])assert.ok(html.includes(text),text);
 assert.doesNotMatch(html,/>1,100,000</);
 assert.match(html,/부가세 포함 원본에서 분리한 매출/);
 assert.match(html,/관리용 산출 · 지급 확정 전/);
 assert.equal(JSON.stringify(input),before);
});

test('미등록 기간은 자료 없음으로 표시하며 0원 이익이나 확정 지급을 만들지 않는다',()=>{
 const input={...period(),rows:[]},html=render(views.IncentivePeriodReport,{period:input});
 assert.match(html,/입력된 산출 자료가 없습니다/);
 assert.ok((html.match(/자료 없음/g)||[]).length>=6);
 assert.match(html,/등록된 내역이 없습니다/);
 assert.match(html,/미정/);
 assert.doesNotMatch(html,/>0<\/strong>|>0원</);
});

test('금액 숨김은 산출값·급여·비율·근거 메모를 함께 가리고 날짜와 상태는 유지한다',()=>{
 const input=period(),before=JSON.stringify(input),html=render(views.IncentivePeriodReport,{period:input},false);
 assert.match(html,/data-financial-masked="true"/);
 for(const value of ['1,000,000','400,000','600,000','420,000','42,000','123,456','70%','10%','912,345','678,901'])assert.ok(!html.includes(value),value);
 assert.match(html,/2028-01-31/);assert.match(html,/초안/);assert.match(html,/미정/);
 assert.equal(JSON.stringify(input),before);
});

test('원본 매출 수정은 부가세 포함 기준을 명시하고 금액 숨김 시 편집 원본을 노출하지 않는다',()=>{
 const input=period(),props={editing:{period:input,version:3,row:input.rows[0]},onClose(){},onSaved(){}};
 const visible=render(views.IncentiveRowEditor,props);
 assert.match(visible,/부가세 포함 원본 매출/);assert.match(visible,/value="1100000"/);assert.match(visible,/기존 원본의 부가세 포함 기준을 유지/);
 const hidden=render(views.IncentiveRowEditor,props,false);
 assert.doesNotMatch(hidden,/1100000|400000|912,345|678,901/);
 assert.match(hidden,/금액 표시를 켜면 수정·저장/);assert.match(hidden,/2028-01-01/);
});

test('월별 매출과 비용 총액은 각각 기준액과 추가 내역을 보여준다',()=>{
 const input=period();
 input.rows[0].adjustments=[
  {id:'additional-sale',kind:'revenue',amount:125001,note:'추가 매출 근거 124,002원'},
  {id:'additional-cost',kind:'cost',amount:278003,note:'추가 비용 근거 287,004원'},
 ];
 const before=JSON.stringify(input);
 const html=render(views.IncentivePeriodReport,{period:input,onEdit(){}});
 assert.match(html,/<summary>매출 내역<\/summary>[\s\S]*?기준 매출[\s\S]*?1,000,000[\s\S]*?125,001/);
 assert.match(html,/<summary>비용 내역<\/summary>[\s\S]*?기준 비용[\s\S]*?400,000[\s\S]*?278,003/);
 for(const value of ['매출 총액','비용 총액','1,125,001','678,003','매출·비용 추가'])assert.ok(html.includes(value),value);

 const hidden=render(views.IncentivePeriodReport,{period:input},false);
 for(const value of ['1,125,001','678,003','125,001','278,003','124,002','287,004'])assert.ok(!hidden.includes(value),value);
 assert.equal(JSON.stringify(input),before);
});

test('추가 입력창은 별도 필드와 기존 추가 내역을 표시하고 원본 수정 필드를 열지 않는다',()=>{
 const input=period(),row=input.rows[0];
 row.adjustments=[{id:'existing-cost',kind:'cost',amount:278003,note:'기존 추가 산출 근거 287,004원'}];
 const props={editing:{period:input,version:3,row,mode:'adjustments'},onClose(){},onSaved(){}};
 const html=render(views.IncentiveRowEditor,props);
 for(const value of ['매출·비용 추가','추가 매출 · 부가세 제외','추가 비용 · 원','추가 내역 메모','이미 반영된 추가 금액','278,003'])assert.ok(html.includes(value),value);
 assert.doesNotMatch(html,/부가세 포함 원본 매출|value="1100000"/);
 const hidden=render(views.IncentiveRowEditor,props,false);
 assert.doesNotMatch(hidden,/278,003|287,004/);
 assert.match(hidden,/금액 표시를 켜면 수정·저장/);
});

test('정산 화면은 실제 분수에서 소수점을 버리고 손실 부호를 보존한다',()=>{
 const input=period();
 input.rows[0].revenue='19.999999';
 input.rows[0].revenueBasis.vatBps=10000;
 input.rows[0].eligibleCosts=11;
 const before=JSON.stringify(input),html=render(views.IncentivePeriodReport,{period:input});
 assert.match(html,/매출 총액<\/h3><strong>9<small>원<\/small>/);
 assert.match(html,/차감 후 이익<\/h3><strong>-1<small>원<\/small>/);
 assert.match(html,/배분 기준액<\/h3><strong>0<small>원<\/small>/);
 assert.doesNotMatch(html,/19\.999999|9\.999999|-1\.000001/);
 assert.equal(JSON.stringify(input),before);
});

const deposit=()=>({id:'clobe-bank:10000000-0000-4000-8000-000000000000:100',date:'2028-01-08',time:'12:06:22',account:'합성 은행 계좌',
 description:'합성 매출 입금 상호',direction:'in',amount:255667,category:'합성 입금 분류'});
const withdrawal=()=>({...deposit(),id:'clobe-bank:10000000-0000-4000-8000-000000000000:101',description:'합성 외주 출금 상호',direction:'out',amount:778899,category:'합성 출금 분류'});

test('은행 거래 표는 입금과 출금, 원본 금액과 선택 반영 금액을 구분한다',()=>{
 const input=period(),incoming=deposit(),outgoing=withdrawal();
 input.rows[0].adjustments=[{id:outgoing.id,kind:'cost',amount:652241,note:'선택 반영 비용 메모'}];
 const props={rows:[incoming,outgoing],period:input,onSelect(){}};
 const html=render(bank.IncentiveBankTable,props);
 for(const value of ['은행 원본 금액','정산 반영','입금','출금','+255,667원','−778,899원','652,241원','미반영','선택','수정'])assert.ok(html.includes(value),value);
 const hidden=render(bank.IncentiveBankTable,props,false);
 for(const value of ['255,667','778,899','652,241','합성 은행 계좌','합성 매출 입금 상호','합성 외주 출금 상호','합성 출금 분류'])assert.ok(!hidden.includes(value),value);
 assert.match(hidden,/2028-01-08/);
 assert.match(hidden,/data-financial-masked="true"/);
});

test('은행 입금 편집은 부가세 제외 금액을 직접 입력하고 기존 선택을 취소할 수 있다',()=>{
 const input=period(),row=deposit();
 const props={editing:{period:input,version:1,row},onClose(){},async onSave(){}};
 const initial=render(bank.IncentiveBankEditor,props);
 assert.match(initial,/인정 매출 · 부가세 제외/);
 assert.match(initial,/value=""/);
 assert.doesNotMatch(initial,/반영 제외/);
 input.rows[0].adjustments=[{id:row.id,kind:'revenue',amount:212121,note:'검토 첨부 원본 717,171원'}];
 const edited=render(bank.IncentiveBankEditor,props);
 assert.match(edited,/value="212121"/);
 assert.match(edited,/반영 제외/);
 const hidden=render(bank.IncentiveBankEditor,props,false);
 assert.doesNotMatch(hidden,/212121|717,171|255,667|합성 매출 입금 상호|합성 은행 계좌/);
});
