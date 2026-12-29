import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import Module from 'node:module';
import {Children,createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {register} from 'tsx/cjs/api';

const require=createRequire(import.meta.url),originalLoad=Module._load,previousCss=require.extensions['.css'];
const unregister=require.extensions['.tsx']?()=>{}:register();
const shell=({children})=>h('div',null,children);
const trigger=({children})=>children;
let views,bank,breakdown,historyView,settlement,privacy,visibility;
try{
 require.extensions['.css']=()=>{};
 Module._load=function(name,parent,isMain){
  if(name.includes('components/ui/dialog'))return {
   Dialog:({open,children})=>h('div',null,open?children:Children.toArray(children).filter(child=>child.type===trigger)),
   DialogTrigger:trigger,DialogContent:({children})=>h('div',{role:'dialog'},children),
   DialogHeader:shell,DialogTitle:({children})=>h('h2',null,children),DialogDescription:({children})=>h('p',null,children),
  };
  if(name==='next/navigation')return {useRouter:()=>({push(){}})};
  return originalLoad.call(this,name,parent,isMain);
 };
 views=require('../components/finance/incentive-report.tsx');
 bank=require('../components/finance/incentive-bank-review.tsx');
 breakdown=require('../components/finance/incentive-month-breakdown.tsx');
 historyView=require('../components/finance/incentive-revision-history.tsx');
 settlement=require('../lib/finance/incentive-settlement.ts');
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

test('정산 화면은 귀속 매출과 비용·Q·P, 개인 지급 예상액과 미정 팀 재원을 구분한다',()=>{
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
 assert.match(html,/<th scope="row">개인 지급 예상 합계<\/th><td><strong>자료 없음<\/strong>/);
 assert.doesNotMatch(html,/월별 인센티브 증감/);
 assert.doesNotMatch(html,/>0<\/strong>|>0원</);
});

test('개인별 지급 예상액을 먼저 표시하고 월별 증감을 합하면 같은 개인 인센티브가 된다',()=>{
 const input={...period(),to:'2028-03-31',paymentDueDate:'2028-04-10',teamBps:1500};
 input.rows.push({...input.rows[0],id:'source-b',from:'2028-02-01',to:'2028-02-13',revenue:'0',eligibleCosts:100000});
 input.rows.push({...input.rows[0],id:'source-c',from:'2028-03-01',to:'2028-03-15',revenue:'330000',eligibleCosts:0});
 const visible=render(views.IncentivePeriodReport,{period:input,version:23});
 const payoutStart=visible.indexOf('<h2>개인별 지급 예상액</h2>');
 const summary=visible.indexOf('<h2>월별 인센티브 증감</h2>');
 assert.ok(payoutStart>visible.indexOf('자료 기준일')&&payoutStart<summary&&summary<visible.indexOf('class="incentive-cards"'));
 assert.match(visible,/자료 기준일 <strong><time dateTime="2028-03-15">2028-03-15/);
 assert.match(visible,/정산 버전 <strong>23<\/strong>/);
 const payout=visible.slice(payoutStart,summary);
 assert.match(payout,/계약 기간 2028-01-01 ~ 2028-03-31/);
 assert.match(payout,/개인 인센티브<\/th><th scope="col">월 급여<small>참고<\/small><\/th><th scope="col">계약 비율<small>참고/);
 assert.match(payout,/<th scope="row">합성 구성원 A<\/th><td><strong>56,000원<\/strong><\/td><td>123,456원<\/td>/);
 assert.match(payout,/<th scope="row">합성 구성원 B<\/th><td><strong>0원<\/strong><\/td><td>미등록<\/td>/);
 assert.match(payout,/<th scope="row">개인 지급 예상 합계<\/th><td><strong>56,000원<\/strong>/);
 assert.match(payout,/팀 전체 재원<small>개인 배분 미정.*84,000원/);
 assert.doesNotMatch(payout,/140,000|개인 인센티브 \+ 팀 재원 합계/);
 const monthly=visible.slice(summary,visible.indexOf('</table>',summary));
 assert.match(monthly,/개인별 월 증감의 합이 계약 기간 지급 예상액/);
 assert.match(monthly,/aria-label="월별 손익과 개인 인센티브 증감 비교"/);
 const monthHeaders=monthly.slice(0,monthly.indexOf('</thead>'));
 assert.match(monthHeaders,/<th scope="col">구분<\/th>.*2028년 1월.*2028년 2월.*2028년 3월/);
 const financials=monthly.slice(monthly.indexOf('class="incentive-monthly-financials"'),monthly.indexOf('</tbody>'));
 assert.match(financials,/매출<small>부가세 제외<\/small>.*1,000,000.*300,000/);
 assert.match(financials,/인정 비용<\/th>.*400,000.*100,000/);
 assert.match(financials,/<button[^>]*incentive-monthly-breakdown-trigger[^>]*>.*2028년 1월 매출 .*1,000,000.*내역 보기/);
 assert.match(financials,/<button[^>]*incentive-monthly-breakdown-trigger[^>]*>.*2028년 2월 인정 비용 .*100,000.*내역 보기/);
 assert.match(financials,/차감 후 이익<\/th>.*600,000.*<td class="incentive-negative">.*-100,000/);
 const personalMonth=(monthly.match(/<tr><th scope="row">합성 구성원 A<\/th>.*?<\/tr>/)||[])[0];
 assert.ok(personalMonth);
 const changes=[...personalMonth.matchAll(/<strong(?:[^>]*)>([+-]?[\d,]+)<\/strong>/g)].map(match=>Number(match[1].replaceAll(',','')));
 assert.deepEqual(changes,[42000,-7000,21000]);
 assert.equal(changes.reduce((sum,change)=>sum+change,0),settlement.calculateIncentiveSettlement(input).people[0].personalAmount);
 assert.match(personalMonth,/<strong class="incentive-negative">-7,000<\/strong>/);
 assert.match(monthly,/2028-02-13/);
 assert.match(monthly,/<tfoot><tr><th scope="row">팀 재원 증감<\/th>.*\+63,000.*-10,500.*\+31,500/);
 assert.doesNotMatch(monthly,/누적|팀 전체 재원|합계|56,000/);
 const hidden=render(views.IncentivePeriodReport,{period:input},false);
 assert.match(hidden,/개인별 지급 예상액/);
 assert.match(hidden,/월별 인센티브 증감/);
 assert.doesNotMatch(hidden,/[+-](42|7|21|63|100),000|[+-](10|31),500|[346]00,000|1,000,000|123,456|56,000|84,000|10%|incentive-negative/);
});

test('배분이 정해지면 개인분과 팀 배분액을 한 번씩 합산하고 팀 비율 0%도 표시한다',()=>{
 const input=period();
 input.people[0].teamShareBps=750;
 input.people[1].teamShareBps=250;
 input.people.push({id:'person-c',label:'합성 구성원 C',personalBps:500,teamShareBps:0});
 input.rows.push({...input.rows[0],id:'source-b',from:'2028-02-01',to:'2028-02-29',revenue:'0',eligibleCosts:100000});
 const visible=render(views.IncentivePeriodReport,{period:input});
 const [payout,monthly]=visible.split('<h2>월별 인센티브 증감</h2>');
 assert.match(payout,/지급 예상액<small>개인 \+ 팀<\/small>.*개인분.*팀 배분액.*월 급여/);
 assert.doesNotMatch(payout,/개인 배분 미정|incentive-team-total/);
 const row=(name)=>payout.split(name+'</th>')[1].split('</tr>')[0];
 assert.match(row('합성 구성원 A'),/^<td><strong>61,250원<\/strong><\/td><td>35,000원<small>10%<\/small><\/td><td>26,250원<small>7\.5%<\/small><\/td><td>123,456원/);
 assert.match(row('합성 구성원 B'),/8,750원.*0원<small>0%.*8,750원<small>2\.5%/);
 assert.match(row('합성 구성원 C'),/17,500원.*17,500원<small>5%.*0원<small>0%/);
 assert.match(row('합계'),/87,500원.*52,500원.*35,000원<small>10%/);
 assert.match(monthly,/합성 구성원 A.*?\+73,500.*?-12,250/);
 assert.match(monthly,/팀 재원 증감<small>개인별 금액에 포함<\/small>.*?\+42,000.*?-7,000/);
 const hidden=render(views.IncentivePeriodReport,{period:input},false);
 assert.doesNotMatch(hidden,/61,250|35,000|26,250|8,750|17,500|87,500|52,500|123,456|73,500|12,250|42,000|7,000|\d%/);
 assert.match(hidden,/data-financial-masked="true"/);
 const empty=render(views.IncentivePeriodReport,{period:{...input,rows:[]}});
 assert.match(empty,/합성 구성원 C<\/th><td><strong>자료 없음<\/strong><\/td><td>자료 없음<small>5%<\/small><\/td><td>자료 없음<small>0%/);
 assert.doesNotMatch(empty,/개인 배분 미정|월별 인센티브 증감/);
});

test('정산 변경 이력은 KST와 저장 버전을 표시하고 금액이 바뀐 최근 항목을 먼저 펼친다',()=>{
 const revision=(version,savedAt,before,after,rows)=>({version,savedAt,before,after,rows});
 const estimate=(personal,team,total,eligibleCosts)=>({revenue:78001,eligibleCosts,profit:78001-eligibleCosts,distributableBase:null,
  teamPoolAmount:team,totalAllocation:total,people:[{id:'person-a',label:'합성 대상자',personalAmount:personal}],
 });
 const before=estimate(15001,25003,40004,43007),after=estimate(19005,28007,47012,39111);
 const row={id:'row-a',change:'changed',range:{before:{from:'2028-01-01',to:'2028-01-31'},after:{from:'2028-01-01',to:'2028-01-30'}},
  baseCost:{before:34201,after:30501},evidence:[{field:'note',before:'민감 메모 456,001원',after:'새 계산 근거 989,123원'}],
  adjustments:[{change:'added',before:null,after:{id:'manual-cost',kind:'cost',amount:17003,note:'합성 반영 메모',classification:null}}],
 };
 const history={version:8,period:{id:'synthetic-period',label:'합성 기간'},estimatesBasis:'current-contract',nextBeforeVersion:null,revisions:[
  revision(8,'2028-01-31T23:46:00Z',after,after,[]),revision(7,'2028-01-31T11:35:00Z',before,after,[row]),
 ]};
 const html=render(historyView.IncentiveHistoryList,{history});
 assert.match(html,/dateTime="2028-01-31T23:46:00Z">2028\. 02\. 01\. 08:46 KST/);
 const details=html.match(/<details[^>]*>[^]*?<\/details>/g)??[];
 assert.equal(details.length,2);
 assert.doesNotMatch(details[0],/<details[^>]+open/);
 assert.match(details[0],/버전 8 · 변경 0건/);assert.match(details[0],/금액 동일/);
 assert.match(details[1],/<details[^>]+open=""/);assert.match(details[1],/버전 7 · 변경 1건/);
 for(const value of ['2028-01-30','이전 귀속 기간','수정 전','수정 후','정산 기간 실적','인정 비용','정산 기간 예상 인센티브','기준 비용','합성 대상자','팀 전체 재원','개인·팀 합계','78,001','43,007','39,111','15,001','19,005','25,003','28,007','40,004','47,012','34,201','30,501','17,003','합성 반영 메모','456,001','989,123'])assert.ok(details[1].includes(value),value);
 const hidden=render(historyView.IncentiveHistoryList,{history},false);
 assert.match(hidden,/금액 동일|2028-01-30/);
 assert.doesNotMatch(hidden,/\b(?:78,001|43,007|39,111|15,001|19,005|25,003|28,007|40,004|47,012|34,201|30,501|17,003|456,001|989,123)\b|합성 반영 메모/);
});

test('정산 이력 버튼은 조회 전 숫자를 만들지 않고 성공한 빈 목록만 실제 이력 없음으로 표시한다',()=>{
 const trigger=render(historyView.IncentiveRevisionHistory,{periodId:'synthetic-period',version:7});
 assert.match(trigger,/변경 이력<\/button>/);
 assert.doesNotMatch(trigger,/저장된 변경 이력이 없습니다|최근 저장/);
 const empty=render(historyView.IncentiveHistoryList,{history:{version:7,period:{id:'synthetic-period',label:'합성 기간'},estimatesBasis:'current-contract',revisions:[],nextBeforeVersion:null}});
 assert.match(empty,/저장된 변경 이력이 없습니다/);
 assert.doesNotMatch(empty,/최근 저장|금액 동일/);
});

test('월 매출 상세는 토스와 토스 외 순매출, 원 미만 표시 차이, 미확인 근거를 구분한다',()=>{
 const input=period();
 input.rows[0].revenue='10';
 const source={group:'합성 채널',label:'합성 매출',source:'합성 원본',amount:5};
 input.rows[0].breakdown={revenue:[{...source,channel:'toss'},{...source,channel:'non-toss'}],cost:[]};
 const renderBreakdown=(input,visible=true)=>{
  const result=settlement.calculateIncentiveSettlement(input);
  return render(breakdown.IncentiveMonthlyRevenueBreakdown,{total:result.monthlyAllocations[0].revenue,rows:result.rows},visible);
 };
 const visible=renderBreakdown(input);
 assert.match(visible,/매출 총액<small>부가세 제외<\/small>.*9원/);
 assert.match(visible,/토스 매출<\/dt><dd>.*?>4원/);
 assert.match(visible,/토스 외 매출<\/dt><dd>.*?>4원/);
 assert.match(visible,/원 미만 표시 차이<\/dt><dd>.*?>1원/);
 assert.doesNotMatch(visible,/채널 미확인/);

 input.rows[0].breakdown.revenue=[{...source,channel:'non-toss'},source];
 const partial=renderBreakdown(input);
 assert.match(partial,/토스 매출<\/dt><dd>미확인<\/dd>/);
 assert.match(partial,/토스 외 매출<\/dt><dd>.*?>4원/);
 assert.match(partial,/채널 미확인<\/dt><dd>.*?>4원/);
 const hidden=renderBreakdown(input,false);
 assert.match(hidden,/토스 외 매출<\/dt><dd>.*?data-financial-masked="true"/);
 assert.match(hidden,/채널 미확인/);
 assert.doesNotMatch(hidden,/>[149]원</);
});

test('월 인정 비용은 여러 기간의 과목과 실제 추가 비용을 한 번 합산하고 미분류·제외·기준액 차이를 표시한다',()=>{
 const input=period(),first=input.rows[0];
 first.to='2028-01-15';
 first.adjustments=[
  {id:'labeled',kind:'cost',amount:100001,note:'합성 승인 메모'},
  {id:'sale',kind:'revenue',amount:70000,note:'합성 추가 매출'},
 ];
 first.breakdown={revenue:[],cost:[{group:'합성 과목',label:'첫 합성 내역',amount:350000,source:'합성 근거'}],
  excludedCosts:[{group:'합성 제외 과목',label:'합성 제외 비용',amount:29341,source:'합성 제외 근거'}],
  costAdjustmentGroups:[
   {id:'labeled',group:'합성 과목',label:'둘째 합성 내역'},
   {id:'sale',group:'합성 과목',label:'비용이 아닌 항목'},
   {id:'removed',group:'합성 과목',label:'삭제된 항목'},
  ],
 };
 input.rows.push({id:'second',from:'2028-01-16',to:'2028-01-31',revenue:'0',eligibleCosts:200003,
  status:'draft',source:'합성 자료',note:'합성 메모',adjustments:[{id:'unlabeled',kind:'cost',amount:13700,note:'미분류 합성 비용'}],
 });
 const result=settlement.calculateIncentiveSettlement(input),month=result.monthlyAllocations[0];
 assert.deepEqual(month.rowIds,[first.id,'second']);
 assert.equal(month.eligibleCosts,713704);
 const props={total:month.eligibleCosts,rows:result.rows};
 const visible=render(breakdown.IncentiveMonthlyCostBreakdown,props);
 assert.match(visible,/<summary>[^]*?합성 과목[^]*?2건[^]*?450,001원[^]*?<\/summary>/);
 for(const value of ['인정 비용 총액','713,704','첫 합성 내역','둘째 합성 내역','합성 승인 메모','기준액 차이','50,000','세부 미등록 기준 비용','200,003','추가 비용','13,700','미분류 합성 비용','인센티브 비용 제외'])assert.ok(visible.includes(value),value);
 assert.match(visible,/<del class="incentive-breakdown-money">29,341원<\/del>/);
 assert.doesNotMatch(visible,/비용이 아닌 항목|삭제된 항목|70,000원/);
 const hidden=render(breakdown.IncentiveMonthlyCostBreakdown,props,false);
 assert.match(hidden,/세부 미등록 기준 비용|인센티브 비용 제외/);
 assert.doesNotMatch(hidden,/713,704|450,001|50,000|200,003|13,700|29,341|합성 과목|합성 승인 메모|미분류 합성 비용/);
});

test('금액 숨김은 산출값·급여·비율·근거 메모를 함께 가리고 날짜와 상태는 유지한다',()=>{
 const input=period(),before=JSON.stringify(input),html=render(views.IncentivePeriodReport,{period:input},false);
 assert.match(html,/data-financial-masked="true"/);
 for(const value of ['1,000,000','400,000','600,000','420,000','42,000','123,456','70%','10%','912,345','678,901'])assert.ok(!html.includes(value),value);
 assert.match(html,/2028-01-31/);assert.match(html,/초안/);assert.match(html,/미정/);
 assert.equal(JSON.stringify(input),before);
});

test('명시한 확인 대기 항목만 월별로 분리하며 노출 제어와 기존 계산을 유지한다',()=>{
 const input=period();
 input.rows[0].note='본문 반영 보류 · 앞에 글자가 있는 메모\n반영 중 · ';
 const ordinary=render(views.IncentivePeriodReport,{period:input});
 assert.doesNotMatch(ordinary,/확인 대기/);
 assert.match(ordinary,/본문 반영 보류 · 앞에 글자가 있는 메모/);
 input.rows[0].note='원문 유지\r\n반영 중 · 합성 비용 25,432원\r\n반영 보류 · 합성 입금 31,547원\n추가 근거';
 input.rows.push({...input.rows[0],id:'source-b',from:'2028-02-01',to:'2028-02-29',revenue:'0',eligibleCosts:0,note:'반영 보류 · 합성 출금 98,765원'});
 const before=JSON.stringify(input);
 const html=render(views.IncentivePeriodReport,{period:input});
 const start=html.indexOf('<h2>확인 대기</h2>'),end=html.indexOf('<h2>월별 산출 내역</h2>');
 assert.ok(start>html.indexOf('class="incentive-cards"')&&start<end);
 const queue=html.slice(start,end);
 assert.match(queue,/2028년 1월.*비용 포함.*합성 비용 25,432원.*반영 보류.*합성 입금 31,547원.*2028년 2월.*반영 보류.*합성 출금 98,765원/);
 assert.match(html.slice(end),/원문 유지\n추가 근거/);
 assert.doesNotMatch(html.slice(end),/25,432|31,547|98,765/);
 assert.match(html.slice(0,start),/42,000원/);
 const hidden=render(views.IncentivePeriodReport,{period:input},false);
 assert.match(hidden,/확인 대기.*비용 포함.*반영 보류/);
 assert.doesNotMatch(hidden,/25,432|31,547|98,765/);
 const editor=render(views.IncentiveRowEditor,{editing:{period:input,version:1,row:input.rows[0]},onClose(){},onSaved(){}});
 assert.match(editor,/반영 중 · 합성 비용 25,432원/);
 assert.equal(JSON.stringify(input),before);
});

test('소수 순매출의 단일 월 근거는 추가 매출과 분리하고 변경된 원본에 예전 채널을 붙이지 않는다',()=>{
 const input=period();
 const source=input.rows[0];
 delete source.revenueBasis;
 source.revenue='123456.123456';
 source.breakdown={cost:[],revenue:[],revenueBaseChannel:{channel:'toss',expectedSourceRevenue:source.revenue}};
 source.adjustments=[{id:'add',kind:'revenue',amount:105,note:'추가분'}];
 const show=(visible=true)=>render(breakdown.IncentiveMonthBreakdown,{row:settlement.calculateIncentiveSettlement(input).rows[0],kind:'revenue'},visible);
 const html=show();
 assert.match(html,/토스 매출<\/dt><dd>.*?123,456원/);
 assert.match(html,/123,561원/);
 assert.doesNotMatch(show(false),/123,456|123,561/);
 source.revenue='123456.123457';
 assert.doesNotMatch(show(),/토스 매출/);
});

test('원본 매출 수정은 부가세 포함 기준을 명시하고 금액 숨김 시 편집 원본을 노출하지 않는다',()=>{
 const input=period(),props={editing:{period:input,version:3,row:input.rows[0]},onClose(){},onSaved(){}};
 const visible=render(views.IncentiveRowEditor,props);
 assert.match(visible,/부가세 포함 원본 매출/);assert.match(visible,/value="1100000"/);assert.match(visible,/기존 원본의 부가세 포함 기준을 유지/);
 const hidden=render(views.IncentiveRowEditor,props,false);
 assert.doesNotMatch(hidden,/1100000|400000|912,345|678,901/);
 assert.match(hidden,/금액 표시를 켜면 수정·저장/);assert.match(hidden,/2028-01-01/);
});

test('월별 총액에는 매출과 비용 상세 버튼을 각각 표시한다',()=>{
 const input=period();
 input.rows[0].adjustments=[
  {id:'additional-sale',kind:'revenue',amount:125001,note:'추가 매출 근거 124,002원'},
  {id:'additional-cost',kind:'cost',amount:278003,note:'추가 비용 근거 287,004원'},
 ];
 const before=JSON.stringify(input);
 const html=render(views.IncentivePeriodReport,{period:input,onEdit(){}});
 for(const value of ['매출 총액','비용 총액','매출 내역 보기','비용 내역 보기','1,125,001','678,003','매출·비용 추가'])assert.ok(html.includes(value),value);
 assert.doesNotMatch(html,/추가 매출 근거|추가 비용 근거/);

 const hidden=render(views.IncentivePeriodReport,{period:input},false);
 for(const value of ['1,125,001','678,003','125,001','278,003','124,002','287,004'])assert.ok(!hidden.includes(value),value);
 assert.equal(JSON.stringify(input),before);
});

test('월별 매출 상세는 원본·환불·부가세·구성 차이·추가 내역을 구분한다',()=>{
 const input=period();
 input.rows[0].breakdown={revenue:[
  {group:'결제',label:'합성 결제 매출',amount:900000,source:'합성 결제 근거'},
  {group:'기타',label:'합성 제휴 매출',amount:215000,source:'합성 제휴 근거'},
  {group:'환불',label:'합성 환불',amount:-35000,source:'합성 환불 근거'},
 ],cost:[]};
 input.rows[0].adjustments=[{id:'extra-revenue',kind:'revenue',amount:125001,note:'직접 추가한 매출'}];
 const row=settlement.calculateIncentiveSettlement(input).rows[0];
 const html=render(breakdown.IncentiveMonthBreakdown,{row,kind:'revenue'});
 for(const value of ['매출 총액','1,125,001','기준 매출','1,000,000','합성 결제 매출','합성 결제 근거','900,000','합성 제휴 매출','215,000','합성 환불','-35,000','기준액 차이','20,000','부가세 포함 원본','1,100,000','분리한 부가세','100,000','추가 매출','125,001','직접 추가한 매출']){
  assert.ok(html.includes(value),value);
 }
 const hidden=render(breakdown.IncentiveMonthBreakdown,{row,kind:'revenue'},false);
 for(const value of ['1,125,001','900,000','215,000','35,000','20,000','1,100,000','125,001','합성 결제 매출','합성 결제 근거','직접 추가한 매출']){
  assert.ok(!hidden.includes(value),value);
 }
 assert.match(hidden,/기준액 차이|분리한 부가세/);
 assert.match(hidden,/data-financial-masked="true"/);
});

test('월별 비용 상세는 계정과목 소계와 세부 근거를 펼치고 은행 추가비용을 표시한다',()=>{
 const input=period();
 input.rows[0].breakdown={revenue:[],cost:[
  {group:'합성 계정 A',label:'합성 비용 가',amount:65000,source:'합성 원본 가'},
  {group:'합성 계정 A',label:'합성 비용 나',amount:120000,source:'합성 원본 나'},
  {group:'합성 계정 B',label:'합성 비용 다',amount:210000,source:'합성 원본 다'},
 ]};
 input.rows[0].adjustments=[{id:'clobe-bank:10000000-0000-4000-8000-000000000000:105',kind:'cost',amount:278003,note:'은행 근거 합성'}];
 const row=settlement.calculateIncentiveSettlement(input).rows[0];
 const html=render(breakdown.IncentiveMonthBreakdown,{row,kind:'cost'});
 assert.match(html,/<summary>[\s\S]*?합성 계정 A[\s\S]*?2건[\s\S]*?185,000[\s\S]*?<\/summary>[\s\S]*?합성 비용 가[\s\S]*?합성 원본 가[\s\S]*?65,000/);
 for(const value of ['비용 총액','678,003','기준 비용','400,000','합성 계정 B','210,000','기준액 차이','5,000','추가 비용','278,003','은행 거래 반영','은행 근거 합성'])assert.ok(html.includes(value),value);
 const hidden=render(breakdown.IncentiveMonthBreakdown,{row,kind:'cost'},false);
 for(const value of ['678,003','400,000','185,000','278,003','합성 계정 A','합성 비용 가','합성 원본 가','은행 근거 합성'])assert.ok(!hidden.includes(value),value);
 assert.match(hidden,/은행 거래 반영/);
});

test('비용 제외 항목은 취소선과 근거를 보여주고 월별 인정 비용에 합산하지 않는다',()=>{
 const input=period();
 input.rows[0].breakdown={revenue:[],cost:[
  {group:'합성 인정 계정',label:'합성 인정 비용',amount:400000,source:'합성 인정 근거'},
 ],excludedCosts:[
  {group:'합성 미인정 계정',label:'합성 미인정 비용',amount:345821,source:'합계에서 제외한 합성 근거 345,821원'},
 ]};
 const row=settlement.calculateIncentiveSettlement(input).rows[0];
 const visible=render(breakdown.IncentiveMonthBreakdown,{row,kind:'cost'});
 assert.match(visible,/<strong class="incentive-breakdown-money">400,000원<\/strong>/);
 assert.match(visible,/class="incentive-breakdown-section incentive-breakdown-excluded" aria-label="인센티브 비용 제외"[\s\S]*?<h3>인센티브 비용 제외<\/h3>[\s\S]*?합성 미인정 비용[\s\S]*?합계에서 제외한 합성 근거[\s\S]*?<del class="incentive-breakdown-money">345,821원<\/del>/);
 assert.doesNotMatch(visible,/745,821|기준액 차이/);

 const hidden=render(breakdown.IncentiveMonthBreakdown,{row,kind:'cost'},false);
 assert.match(hidden,/<h3>인센티브 비용 제외<\/h3>[\s\S]*?<del class="incentive-breakdown-money"><span[^>]*data-financial-masked="true"/);
 assert.doesNotMatch(hidden,/345,821|합성 미인정 비용|합계에서 제외한 합성 근거/);
 assert.doesNotMatch(render(breakdown.IncentiveMonthBreakdown,{row,kind:'revenue'}),/인센티브 비용 제외|345,821/);
});

test('세부 자료가 없는 월은 저장된 기준액과 추가 금액만 보여준다',()=>{
 const input=period();
 input.rows[0].adjustments=[{id:'manual-cost',kind:'cost',amount:278003,note:'정산 비용 근거'}];
 const row=settlement.calculateIncentiveSettlement(input).rows[0];
 const html=render(breakdown.IncentiveMonthBreakdown,{row,kind:'cost'});
 for(const value of ['기준 비용','400,000','기준 비용의 세부 자료가 등록되지 않았습니다','추가 비용','278,003','정산 비용 근거','678,003'])assert.ok(html.includes(value),value);
 assert.doesNotMatch(html,/기준액 차이|분리한 부가세|인센티브 비용 제외/);
});

test('추가 입력창은 별도 필드와 기존 추가 내역을 표시하고 원본 수정 필드를 열지 않는다',()=>{
 const input=period(),row=input.rows[0];
 row.adjustments=[
  {id:'existing-cost',kind:'cost',amount:278003,note:'기존 추가 산출 근거 287,004원'},
  {id:'existing-revenue',kind:'revenue',amount:273009,note:'추가 매출 산출 근거'},
  {id:'clobe-bank:10000000-0000-4000-8000-000000000000:105',kind:'cost',amount:311003,note:'은행 거래 산출 근거'},
 ];
 const props={editing:{period:input,version:3,row,mode:'adjustments'},onClose(){},onSaved(){}};
 const html=render(views.IncentiveRowEditor,props);
 for(const value of ['매출·비용 추가','추가 매출 · 부가세 제외','추가 비용 · 원','추가 내역 메모','이미 반영된 추가 금액','278,003','추가 매출 산출 근거','은행 거래 반영'])assert.ok(html.includes(value),value);
 assert.equal((html.match(/>반영 제외<\/button>/g)||[]).length,1);
 assert.match(html,/<button[^>]+type="button"[^>]*>반영 제외<\/button>/);
 assert.equal((html.match(/>4대보험 납부 전 반영<\/button>/g)||[]).length,1);
 assert.doesNotMatch(html,/부가세 포함 원본 매출|value="1100000"/);
 const hidden=render(views.IncentiveRowEditor,props,false);
 assert.doesNotMatch(hidden,/278,003|287,004|273,009|311,003/);
 assert.match(hidden,/<button[^>]+disabled=""[^>]*>반영 제외<\/button>/);
 assert.match(hidden,/<button[^>]+disabled=""[^>]*>4대보험 납부 전 반영<\/button>/);
 assert.match(hidden,/금액 표시를 켜면 수정·저장/);
});

test('4대보험 납부 전 반영 지정은 한 달의 수동 비용에 적용하고 같은 월의 기존 지정이 있으면 제공하지 않는다',()=>{
 const input=period(),row=input.rows[0];
 row.adjustments=[{id:'manual-insurance',kind:'cost',amount:308751,note:'합성 보험 근거'}];
 const props={editing:{period:input,version:1,row,mode:'adjustments'},onClose(){},onSaved(){}};
 const other={...period(),id:'other-period'};
 other.rows[0].adjustments=[{...row.adjustments[0],id:'insurance-advance:2028-01'}];
 const covered=render(views.IncentiveRowEditor,{...props,editing:{...props.editing,periods:[input,other]}});
 assert.doesNotMatch(covered,/>4대보험 납부 전 반영<\/button>/);
 const spanning={...row,to:'2028-02-11'};
 assert.doesNotMatch(render(views.IncentiveRowEditor,{...props,editing:{...props.editing,row:spanning}}),/>4대보험 납부 전 반영<\/button>/);

 row.adjustments[0].id='insurance-advance:2028-01';
 const designated=render(views.IncentiveRowEditor,props);
 assert.match(designated,/4대보험 · 납부 전 반영/);
 assert.doesNotMatch(designated,/>4대보험 납부 전 반영<\/button>/);
 const result=settlement.calculateIncentiveSettlement(input);
 const summary=render(breakdown.IncentiveMonthlyCostBreakdown,{total:result.monthlyAllocations[0].eligibleCosts,rows:result.rows});
 assert.match(summary,/<summary>[^]*?4대보험[^]*?납부 전 반영[^]*?308,751원[^]*?<\/summary>/);
 assert.match(render(breakdown.IncentiveMonthBreakdown,{row:result.rows[0],kind:'cost'}),/<summary>[^]*?4대보험[^]*?납부 전 반영[^]*?308,751원[^]*?<\/summary>/);
 const hidden=render(breakdown.IncentiveMonthlyCostBreakdown,{total:result.monthlyAllocations[0].eligibleCosts,rows:result.rows},false);
 assert.match(hidden,/<summary>[^]*?납부 전 반영[^]*?data-financial-masked="true"/);
 assert.doesNotMatch(hidden,/308,751|합성 보험 근거/);
 assert.equal(result.monthlyAllocations[0].eligibleCosts,input.rows[0].eligibleCosts+308751);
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

test('이전 귀속 보험료는 은행 출금을 보여주고 비용 선택은 막으며 기존 반영을 제외할 수 있다',()=>{
 const input=period(),row={...withdrawal(),insuranceMonth:'2027-12',coveredInsuranceMonth:'2027-12'};
 const table=render(bank.IncentiveBankTable,{rows:[row],period:input,onSelect(){}});
 assert.match(table,/기반영[^]*?2027-12 귀속 4대보험/);
 assert.match(table,/<button[^>]+disabled=""[^>]*>선택<\/button>/);
 assert.match(table,/−778,899원/);
 input.rows[0].adjustments=[{id:row.id,kind:'cost',amount:652241,note:'합성 반영 비용'}];
 const editor=render(bank.IncentiveBankEditor,{editing:{period:input,version:1,row},onClose(){},async onSave(){}});
 assert.match(editor,/2027-12 귀속 4대보험은 납부 전 반영했습니다/);
 assert.match(editor,/<button[^>]+disabled=""[^>]*>정산 반영<\/button>/);
 const remove=editor.match(/<button[^>]+>반영 제외<\/button>/)?.[0];
 assert.ok(remove);
 assert.doesNotMatch(remove,/\sdisabled=""/);
});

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
