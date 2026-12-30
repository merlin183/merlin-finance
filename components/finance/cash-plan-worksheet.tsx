import {FinancialValue,FinancialText,useFinancialVisibility} from './financial-visibility';
import {memo,useCallback,useMemo,useRef,useState,type CSSProperties,type MouseEvent} from 'react';
import {Maximize2,Minimize2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogClose,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {FinanceLink} from './common';
import {CashAccountBalances} from './cash-account-balances';
import type {CashPlanBusiness} from '@/lib/finance/cash-plan';
import type {CashEstimateBusiness} from '@/lib/finance/cash-estimates';
import type {CashPlanWorksheetActualOnlyRow,CashPlanWorksheetBusiness,CashPlanWorksheetRow} from '@/lib/finance/cash-plan-worksheet-model';
import {latestBalanceRecordLabel,type LatestCashBusiness} from '@/lib/finance/latest-cash-balances';
import type {DateRange} from '@/lib/finance/date-range';
import {calendarMonthRange} from '@/lib/finance/transaction-calendar';
import type {TossMonthlySale} from '@/lib/finance/toss-funding';

type WorksheetProps={
 plans:CashPlanBusiness[];
 estimates:Map<string,CashEstimateBusiness>;
 worksheetBusinesses:Map<string,CashPlanWorksheetBusiness>;
 latestBalances:Map<string,LatestCashBusiness>;
 basis:'registered'|'estimated';
 selectedBusiness:string;
 onOpenDetail:(businessId:string,event:MouseEvent<HTMLButtonElement>)=>void;
 onEditBusiness:(businessId:string,event:MouseEvent<HTMLButtonElement>)=>void;
 onConfirmPayment?:(row:CashPlanWorksheetRow,event:MouseEvent<HTMLButtonElement>)=>void;
 onEditActualCategory?:(row:CashPlanWorksheetActualOnlyRow,event:MouseEvent<HTMLButtonElement>)=>void;
 confirmingKey?:string;
 saving?:boolean;
 settlementIncome?:Map<string,number>;
 monthlySales?:ReadonlyMap<string,readonly TossMonthlySale[]>;
 range?:DateRange;
};
const digits=(value:number)=>value.toLocaleString('ko-KR');
const balanceText=(value:number|null)=>value===null?'확인 필요':digits(value);
const paymentDateText=(date:string)=>`${Number(date.slice(5,7))}/${Number(date.slice(8))}`;

const salesStatus:Record<Exclude<TossMonthlySale['status'],'unlinked'>,string>={
 ready:'자료 없음',archived:'자료 없음',loading:'조회 중',error:'조회 실패',
 unsynced:'동기화 필요',future:'집계 전',unavailable:'자료 없음',review:'확인 필요',
};
export function TossMonthlySales({sales}:{sales?:readonly TossMonthlySale[]}){
 const months=sales?.filter(row=>row.status!=='unlinked'||row.bank);
 if(!months?.length)return null;
 const showYear=months.some(row=>row.month.slice(0,4)!==months[0].month.slice(0,4));
 return <div className="cash-toss-sales" role="group" aria-label="월별 매출과 정산 입금" tabIndex={months.length>2?0:undefined}>
  {months.map(({month,through,amount,status,bank})=>{
   const period=`${showYear?month.slice(0,4)+'년 ':''}${Number(month.slice(5))}월`;
   const end=calendarMonthRange(month).to;
   const line=(title:string,value:number|null,until:string|null,state:keyof typeof salesStatus)=><div>
    <dt>{`${period} ${title}`}{until&&until<end&&<time dateTime={until}>{Number(until.slice(8))}일까지</time>}{state==='archived'&&<span>저장분</span>}</dt>
    <dd>{value===null?salesStatus[state]:<strong><FinancialValue value={`${digits(value)}원`}/></strong>}</dd>
   </div>;
   return <dl key={month}>
    {status!=='unlinked'&&line('토스 누적매출',amount,through,status)}
    {status==='unlinked'&&bank&&bank.tossPayout!==null&&bank.tossPayout>0&&line('토스 정산 입금',bank.tossPayout,bank.through,bank.status)}
    {bank&&line('토스 외 매출',bank.nonToss,bank.through,bank.status)}
   </dl>;
  })}
 </div>;
}

function WorksheetItemTitle({row,plannedAccount}:{row:CashPlanWorksheetRow;plannedAccount:string}){
 const {privateText}=useFinancialVisibility();
 const actualDate=row.displayDateIsActual;
 const moved=actualDate&&row.sourceAccountId!==null&&row.sourceAccountId!==row.accountId;
 return <>
  {row.tax&&<span className="cash-worksheet-tax-badge">세금 · 납부기한</span>}
  {row.displayDate?<time dateTime={row.displayDate}>{Number(row.displayDate.slice(5,7))}월 {Number(row.displayDate.slice(8))}일</time>:<span className="cash-worksheet-undated">{row.from.slice(5).replace('-','/')} ~ {row.to.slice(5).replace('-','/')}</span>}
  {' '}<span><FinancialText value={row.title}/></span>
  {row.categoryName&&<span className="cash-worksheet-plan-category"><FinancialText value={row.categoryName}/></span>}
  {actualDate&&<><span className="cash-worksheet-actual-date-badge">실제 출금</span>{row.remainingAmount>0&&<span className="cash-worksheet-remaining-month-budget" title={privateText(row.date?`남은 계획 지급일 ${row.date}`:`${row.from} ~ ${row.to} · 남은 월 예산의 지급일은 미정입니다.`)}>{row.date?<>남은 예정 {row.date!==row.displayDate&&<><time dateTime={row.date}>{paymentDateText(row.date)}</time>{' '}</>}<FinancialValue value={digits(row.remainingAmount)}/></>:<>남은 월예산 <FinancialValue value={digits(row.remainingAmount)}/> <span>· 일자 미정</span></>}{moved&&<small>예정 계좌 <FinancialText value={plannedAccount}/></small>}</span>}</>}
 </>;
}

type ReviewEntry={key:string;date:string|null;title:string}&(
 |{kind:'plan';row:CashPlanWorksheetRow}
 |{kind:'actual';row:CashPlanWorksheetActualOnlyRow}
 |{kind:'payment';row:CashPlanWorksheetRow;payment:CashPlanWorksheetRow['recordedPaymentDates'][number];first:boolean}
 |{kind:'remaining';row:CashPlanWorksheetRow}
);
const returnedAmountFor=(row:CashPlanWorksheetRow)=>{
 const returnedDate=row.confirmation?.returnedDate;
 return row.confirmation?.returnedAmount&&returnedDate&&(row.date!==null||(returnedDate>=row.from&&returnedDate<=row.to))?row.confirmation.returnedAmount:0;
};
function ConfirmPaymentButton({row,name,onConfirmPayment,confirmingKey,saving}:{row:CashPlanWorksheetRow;name:string;onConfirmPayment:WorksheetProps['onConfirmPayment'];confirmingKey?:string;saving?:boolean}){
 const {privateText}=useFinancialVisibility();
 return !row.tax&&onConfirmPayment?<Button type="button" variant="outline" size="sm" className="cash-worksheet-confirm-button" aria-label={privateText(`${name} ${row.title} 출금 확인${row.confirmation?' 수정':''}`)} aria-haspopup="dialog" disabled={saving} onClick={event=>onConfirmPayment(row,event)}>{saving&&confirmingKey===row.key?'저장 중…':row.confirmation?'수정':'확인'}</Button>:null;
}
function SplitPlanStatus({row}:{row:CashPlanWorksheetRow}){
 const {privateText}=useFinancialVisibility();
 const confirmed=row.status==='confirmed'||row.status==='confirmed-partial';
 if(!confirmed&&row.status!=='confirmation-needed'&&row.status!=='over-budget')return null;
 const label=row.status==='confirmed'?'확인 완료':row.status==='confirmed-partial'?'일부 확인':row.status==='over-budget'?'예산 초과':'확인 필요';
 const status=confirmed||row.status==='over-budget'?row.status:'confirmation-needed';
 return <span className={`cash-worksheet-payment-status cash-worksheet-payment-${status}`} title={privateText(confirmed?row.statusLabel:row.reconciliationReason||row.statusLabel)}>{label}</span>;
}

function ActualOnlyWorksheetRow({row,account,onEditCategory,saving}:{row:CashPlanWorksheetActualOnlyRow;account:string;onEditCategory:WorksheetProps['onEditActualCategory'];saving?:boolean}){
 const {privateText}=useFinancialVisibility();
 return <tr className="cash-worksheet-actual-only-row">
  <th scope="row"><time dateTime={row.date}>{Number(row.date.slice(5,7))}월 {Number(row.date.slice(8))}일</time>{' '}<span title={privateText(row.description)}><FinancialText value={row.title}/></span><span className="cash-worksheet-actual-date-badge">실제 출금</span>{row.isInternal&&<span className="cash-worksheet-internal-tag">내부 자금 이동</span>}</th>
  <td className="cash-worksheet-amount"><FinancialValue value={digits(row.amount)}/></td>
  <td className="cash-worksheet-note"><span className="cash-worksheet-source"><FinancialText value={account}/></span><span className="cash-worksheet-actual-only-source">{row.source==='bank-query'?'은행 조회':'통장 거래'}</span>{row.categoryName&&<span className="cash-worksheet-actual-only-category"><FinancialText value={row.categoryName}/></span>}{row.editableTransactionId?onEditCategory&&<Button type="button" variant="outline" size="sm" className="cash-worksheet-confirm-button" aria-label={privateText(`${row.title} 실제 거래 과목 수정`)} aria-haspopup="dialog" disabled={saving} onClick={event=>onEditCategory(row,event)}>과목 수정</Button>:<FinanceLink className="cash-worksheet-actual-apply" href={`/upload?biz=${encodeURIComponent(row.businessId)}`}>불러오기·분류</FinanceLink>}</td>
 </tr>;
}

const BusinessWorksheet=memo(function BusinessWorksheet({plan,estimate,worksheet,latest,basis,selectedBusiness,onOpenDetail,onEditBusiness,onConfirmPayment,onEditActualCategory,confirmingKey,saving,settlementIncome=0,monthlySales,onEnlarge,enlarged=false}:{
 plan:CashPlanBusiness;estimate:CashEstimateBusiness|undefined;
 worksheet:CashPlanWorksheetBusiness|undefined;
 latest:LatestCashBusiness|undefined;
 basis:WorksheetProps['basis'];selectedBusiness:string;onOpenDetail:WorksheetProps['onOpenDetail'];
 onEditBusiness:WorksheetProps['onEditBusiness'];
 onConfirmPayment:WorksheetProps['onConfirmPayment'];confirmingKey:WorksheetProps['confirmingKey'];saving:WorksheetProps['saving'];
 onEditActualCategory:WorksheetProps['onEditActualCategory'];
 settlementIncome?:number;
 monthlySales?:readonly TossMonthlySale[];
 onEnlarge?:(businessId:string,event:MouseEvent<HTMLButtonElement>)=>void;
 enlarged?:boolean;
}){
 const {privateText}=useFinancialVisibility();
 const estimated=basis==='estimated';
 const rows=worksheet?.rows??[];
 const actualOnlyRows=worksheet?.actualOnlyRows??[];
 // Split only the review display. Funding, confirmation and stored plans keep
 // their original monthly row; each bank payment remains visible on its date.
 const reviewRows=[...rows.flatMap<ReviewEntry>(row=>{
  if(!row.displayDateIsActual||row.recordedPaymentDates.length<2)return [{kind:'plan',row,key:row.key,date:row.displayDate,title:row.title}];
  const payments:ReviewEntry[]=row.recordedPaymentDates.map((payment,index)=>({kind:'payment',row,payment,first:index===0,key:JSON.stringify(['plan-payment',row.key,payment.date]),date:payment.date,title:row.title}));
  if(row.remainingAmount>0)payments.push({kind:'remaining',row,key:JSON.stringify(['plan-remaining',row.key]),date:row.date,title:row.title});
  return payments;
 }),...actualOnlyRows.map<ReviewEntry>(row=>({kind:'actual',row,key:row.key,date:row.date,title:row.title}))]
  .sort((left,right)=>(left.date??'9999').localeCompare(right.date??'9999')||left.title.localeCompare(right.title)||left.key.localeCompare(right.key));
 const accounts=useMemo(()=>new Map(plan.accounts.map(({account})=>[account.id,account.name])),[plan.accounts]);
 const total=estimated?(estimate?.total??0):plan.expenses;
 const after=estimated?(plan.balance===null?null:plan.balance-total):plan.afterExpenses;
 const available=estimated?(after===null?null:after-plan.reserve):plan.available;
 const unconfirmed=estimated?[]:plan.unconfirmedExpenses??[];
 const name=plan.business.name;
 return <section className="cash-worksheet-business" aria-label={privateText(`${name} 지출 계획표`)}>
  <header className="cash-worksheet-heading">
   {!enlarged&&<h3><i style={{background:plan.business.color}} aria-hidden="true"/>{name}</h3>}
   <div className="cash-worksheet-heading-actions">
    {!enlarged&&onEnlarge&&<Button
     type="button" variant="outline" size="sm" className="cash-worksheet-enlarge"
     aria-label={privateText(`${name} 지출계획표 크게보기`)} aria-haspopup="dialog"
     onClick={event=>onEnlarge(plan.business.id,event)}
    ><Maximize2 size={13} aria-hidden="true"/>크게보기</Button>}
    <Button
     type="button" variant="outline" size="sm"
     aria-label={privateText(`${name} 계획 편집`)} aria-haspopup="dialog"
     onClick={event=>onEditBusiness(plan.business.id,event)}
    >계획 편집</Button>
    <Button
     type="button" variant="ghost" size="sm" className="cash-plan-overview-detail"
     aria-label={privateText(`${name} 자금 상세보기`)} aria-haspopup="dialog"
     aria-expanded={selectedBusiness===plan.business.id}
     onClick={event=>onOpenDetail(plan.business.id,event)}
    >상세보기</Button>
   </div>
  </header>
  <TossMonthlySales sales={monthlySales}/>
  <div className="cash-worksheet-count"><span>기간 전체 계획 · {rows.length}건{actualOnlyRows.length>0&&<> · 별도 실제 {actualOnlyRows.length}건</>}</span> <span>단위: 원</span></div>
  <div className="cash-worksheet-rows" role="region" aria-label={privateText(`${name} 지출 항목. 항목이 많으면 위아래로 이동할 수 있습니다.`)} tabIndex={0}>
   <table className="cash-worksheet-table">
    <caption className="sr-only">{name} {estimated?'추정':'등록'} 지출 계획. 추정액과 반영 출금이 다르면 추정액에 취소선을 긋고 반영 출금을 표시합니다. 지난 날짜도 유지하며 잔액에서는 남은 예산만 차감합니다.</caption>
    <colgroup><col className="cash-worksheet-item-col"/><col className="cash-worksheet-money-col"/><col className="cash-worksheet-note-col"/></colgroup>
    <thead><tr><th scope="col">품목</th><th scope="col">금액</th><th scope="col">비고</th></tr></thead>
    <tbody>{reviewRows.length?reviewRows.map(entry=>{
     if(entry.kind==='actual')return <ActualOnlyWorksheetRow key={entry.key} row={entry.row} account={accounts.get(entry.row.accountId)||'계좌 미지정'} onEditCategory={onEditActualCategory} saving={saving}/>;
     const row=entry.row;
     const returnedAmount=returnedAmountFor(row);
     if(entry.kind==='payment')return <tr key={entry.key} className={`cash-worksheet-dated-payment-row${row.tax?' cash-worksheet-tax-row':''}`}>
      <th scope="row">{row.tax&&<span className="cash-worksheet-tax-badge">세금 · 납부기한</span>}<time dateTime={entry.payment.date}>{Number(entry.payment.date.slice(5,7))}월 {Number(entry.payment.date.slice(8))}일</time>{' '}<span><FinancialText value={row.title}/></span>{row.categoryName&&<span className="cash-worksheet-plan-category"><FinancialText value={row.categoryName}/></span>}<span className="cash-worksheet-actual-date-badge">실제 출금</span></th>
      <td className="cash-worksheet-amount"><FinancialValue value={digits(entry.payment.amount)}/>{entry.first&&returnedAmount>0&&<small className="cash-worksheet-returned"><span>월 순지출 <FinancialValue value={digits(Math.max(0,(row.recordedAmount??0)-returnedAmount))}/></span><span>반환 <FinancialValue value={digits(returnedAmount)}/></span></small>}</td>
      <td className="cash-worksheet-note"><span className={`cash-worksheet-payment-status cash-worksheet-payment-${row.tax&&row.status==='paid'?'paid':'spent'}`}>{row.tax&&row.status==='paid'?'납부 완료':'출금 반영'}</span>{entry.first&&row.remainingAmount===0&&<SplitPlanStatus row={row}/>}<span className="cash-worksheet-source"><FinancialText value={accounts.get((row.sourceAccountId??row.accountId)??'')||'계좌 미지정'}/></span>{entry.first&&row.remainingAmount===0&&<ConfirmPaymentButton row={row} name={name} onConfirmPayment={onConfirmPayment} confirmingKey={confirmingKey} saving={saving}/>}</td>
     </tr>;
     if(entry.kind==='remaining')return <tr key={entry.key} className={`cash-worksheet-planned-remainder-row${row.tax?' cash-worksheet-tax-row':''}`}>
      <th scope="row">{row.tax&&<span className="cash-worksheet-tax-badge">세금 · 납부기한</span>}{row.date?<time dateTime={row.date}>{Number(row.date.slice(5,7))}월 {Number(row.date.slice(8))}일</time>:<span className="cash-worksheet-undated">{row.from.slice(5).replace('-','/')} ~ {row.to.slice(5).replace('-','/')}</span>}{' '}<span><FinancialText value={row.title}/></span>{row.categoryName&&<span className="cash-worksheet-plan-category"><FinancialText value={row.categoryName}/></span>}<span className="cash-worksheet-remaining-month-budget">남은 예정{row.date===null?' · 일자 미정':''}</span></th>
      <td className="cash-worksheet-amount"><FinancialValue value={digits(row.remainingAmount)}/></td>
      <td className="cash-worksheet-note"><span className="cash-worksheet-payment-status">예정</span><SplitPlanStatus row={row}/><span className="cash-worksheet-source"><FinancialText value={accounts.get(row.accountId??'')||'계좌 미지정'}/></span><ConfirmPaymentButton row={row} name={name} onConfirmPayment={onConfirmPayment} confirmingKey={confirmingKey} saving={saving}/></td>
     </tr>;
     return <tr key={entry.key} className={row.tax?'cash-worksheet-tax-row':''}>
     <th scope="row"><WorksheetItemTitle row={row} plannedAccount={accounts.get(row.accountId??'')||'계좌 미지정'}/></th>
     <td className="cash-worksheet-amount">{returnedAmount>0?<><span className="cash-worksheet-net-label">순지출</span><strong><FinancialValue value={digits(Math.max(0,(row.recordedAmount??0)-returnedAmount))}/></strong><small className="cash-worksheet-returned"><span>출금 <FinancialValue value={digits(row.recordedAmount??0)}/></span><span>반환 <FinancialValue value={digits(returnedAmount)}/></span></small></>:row.recordedAmount!==null&&row.recordedAmount>0&&row.recordedAmount!==row.originalAmount?<><del className="cash-worksheet-estimate-changed"><span className="sr-only">추정 금액 </span><FinancialValue value={digits(row.originalAmount)}/></del><span className="cash-worksheet-actual"><span className="sr-only">반영 출금 </span><FinancialValue value={digits(row.recordedAmount)}/></span></>:<FinancialValue value={digits(row.originalAmount)}/>}</td>
     <td className="cash-worksheet-note">
      <span className={`cash-worksheet-payment-status cash-worksheet-payment-${row.status}`} title={privateText(row.status==='confirmed'||row.status==='confirmed-partial'?row.statusLabel:row.reconciliationReason||row.statusLabel)}>{row.tax&&row.status==='paid'?'납부 완료':row.status==='confirmed'?'확인 완료':row.status==='confirmed-partial'?'일부 확인':row.status==='confirmation-needed'||row.recordedAmount===null?'확인 필요':row.recordedAmount>0?'출금 반영':'미반영'}</span>
      <span className="cash-worksheet-source"><FinancialText value={accounts.get((row.displayDateIsActual?(row.sourceAccountId??row.accountId):row.accountId)??'')||'계좌 미지정'}/></span>
      <ConfirmPaymentButton row={row} name={name} onConfirmPayment={onConfirmPayment} confirmingKey={confirmingKey} saving={saving}/>
     </td>
    </tr>;}):<tr><td colSpan={3} className="cash-worksheet-empty">선택 기간에 표시할 계획이 없습니다.<small>제외한 항목은 계획 편집에서 확인할 수 있습니다.</small></td></tr>}</tbody>
   </table>
  </div>
  <div className="cash-worksheet-total"><strong>남은 지출 합계</strong><b><FinancialValue value={digits(total)}/></b></div>
  {unconfirmed.length>0&&<p className="cash-worksheet-pending" title="지난 일정은 남은 지출 합계에서 제외했습니다. 상세보기에서 지급 여부를 확인하세요.">지난 일정 확인 {unconfirmed.length}건 · <FinancialValue value={digits(unconfirmed.reduce((sum,item)=>sum+item.amount,0))}/>원</p>}
  <dl className="cash-worksheet-balances">
   <div className="cash-worksheet-current"><dt>현재 기록 잔액{(latest?.accounts.length??0)>1?' · 합계':''}<small>{latestBalanceRecordLabel(latest)}</small></dt><dd className={latest?.balance==null?'cash-plan-unknown':latest.balance<0?'negative':''}><FinancialValue value={balanceText(latest?.balance??null)}/>{latest?.balance===null&&latest.accounts.some(item=>item.snapshot.balance!==null)&&<small>확인된 소계 <FinancialValue value={digits(latest.knownBalance)}/></small>}</dd></div>
   {(latest?.accounts.length??0)>0&&<div className="cash-worksheet-account-breakdown"><dt className="sr-only">계좌별 잔액</dt><dd><CashAccountBalances business={latest}/></dd></div>}
   <div><dt>지출 후 잔액</dt><dd className={after===null?'cash-plan-unknown':after<0?'negative':''}><FinancialValue value={balanceText(after)}/></dd></div>
   <div><dt>가용자금 <small>유보액 제외</small></dt><dd className={available===null?'cash-plan-unknown':available<0?'negative':''}><FinancialValue value={balanceText(available)}/></dd></div>
   {settlementIncome>0&&<><div className="cash-worksheet-toss-income"><dt>토스 입금 예정</dt><dd>+<FinancialValue value={digits(settlementIncome)}/></dd></div><div className="cash-worksheet-toss-projection"><dt>정산 반영 가용자금</dt><dd className={available===null?'cash-plan-unknown':available+settlementIncome<0?'negative':''}><FinancialValue value={balanceText(available===null?null:available+settlementIncome)}/></dd></div></>}
  </dl>
  {latest?.accounts.some(({snapshot})=>snapshot.source==='clobe'&&snapshot.ledgerBalance!==undefined&&snapshot.ledgerBalance!==snapshot.balance)&&<details className="cash-worksheet-pending"><summary>잔액·거래 대조 필요</summary><p>Clobe 수집 잔액과 저장된 거래 잔액이 다릅니다. 출금 확인과 거래 업로드 적용 상태를 확인하세요.</p></details>}
 </section>;
});

export function CashPlanWorksheet({
 plans,estimates,worksheetBusinesses,latestBalances,basis,selectedBusiness,
 onOpenDetail,onEditBusiness,onConfirmPayment,onEditActualCategory,
 confirmingKey,saving,settlementIncome,monthlySales,range,
}:WorksheetProps){
 const {privateText}=useFinancialVisibility();
 const [expandedBusinessId,setExpandedBusinessId]=useState('');
 const [maximized,setMaximized]=useState(false);
 const enlargeTriggerRef=useRef<HTMLButtonElement|null>(null);
 const closeButtonRef=useRef<HTMLButtonElement|null>(null);
 const openWorksheet=useCallback((businessId:string,event:MouseEvent<HTMLButtonElement>)=>{
  enlargeTriggerRef.current=event.currentTarget;
  setMaximized(false);
  setExpandedBusinessId(businessId);
 },[]);
 const expandedPlan=plans.find(plan=>plan.business.id===expandedBusinessId);
 // Both surfaces receive the same rows, privacy context and original callbacks.
 // Leave the large view mounted when a sibling edit/confirmation dialog opens,
 // so its existing return-focus target remains connected after that dialog closes.
 const businessWorksheet=(plan:CashPlanBusiness,enlarged=false)=><BusinessWorksheet
  key={plan.business.id}
  plan={plan}
  estimate={estimates.get(plan.business.id)}
  worksheet={worksheetBusinesses.get(plan.business.id)}
  latest={latestBalances.get(plan.business.id)}
  basis={basis}
  selectedBusiness={selectedBusiness}
  onOpenDetail={onOpenDetail}
  onEditBusiness={onEditBusiness}
  onConfirmPayment={onConfirmPayment}
  onEditActualCategory={onEditActualCategory}
  confirmingKey={confirmingKey}
  saving={saving}
  settlementIncome={settlementIncome?.get(plan.business.id)??0}
  monthlySales={monthlySales?.get(plan.business.id)}
  onEnlarge={openWorksheet}
  enlarged={enlarged}
 />;
 return <>
  <div className="cash-worksheet-scroll" role="region" aria-label="사업자별 지출 계획표">
   <details className="cash-worksheet-legend">
    <summary>표 읽는 법</summary>
    <p>매월 1일부터 토스 누적매출은 매출일 기준으로 취소를 반영한 수수료 차감 전 금액입니다. 토스 외 매출과 토스 정산 입금은 통장 입금일 기준이며 잔액에 다시 더하지 않습니다.</p>
    <p>실제 출금이 다르면 <del>추정액</del> 아래에 실제액을 표시합니다. 잔액은 남은 예산만 차감합니다.</p>
    <p>동기화한 은행 출금도 계획에 반영합니다. 비고의 ‘확인’으로 지급 여부를 직접 반영할 수 있습니다.</p>
   </details>
   <div className="cash-worksheet-grid" style={{'--worksheet-columns':Math.max(1,Math.min(plans.length,4))} as CSSProperties}>
    {plans.map(plan=>businessWorksheet(plan))}
   </div>
  </div>
  <Dialog open={!!expandedPlan} onOpenChange={open=>{
   if(!open){
    setExpandedBusinessId('');
    setMaximized(false);
   }
  }}>
   <DialogContent
    className={`cash-worksheet-dialog${maximized?' cash-worksheet-dialog-maximized':''}`}
    showCloseButton={false}
    onOpenAutoFocus={event=>{
     event.preventDefault();
     closeButtonRef.current?.focus({preventScroll:true});
    }}
    onCloseAutoFocus={event=>{
     event.preventDefault();
     enlargeTriggerRef.current?.focus({preventScroll:true});
    }}
   >
    <DialogHeader className="cash-worksheet-dialog-header">
     <div>
      <DialogTitle>{expandedPlan&&<FinancialText value={expandedPlan.business.name}/>} 지출계획표</DialogTitle>
      <DialogDescription>
       {range&&<>{range.from} ~ {range.to} · </>}단위: 원
       {!maximized&&<span className="cash-worksheet-resize-hint">오른쪽 아래 모서리를 끌어 크기 조절</span>}
      </DialogDescription>
     </div>
     <div className="cash-worksheet-dialog-actions">
      <Button
       type="button" variant="outline" size="sm"
       onClick={()=>setMaximized(value=>!value)}
       aria-label={maximized?'지출계획표 원래 크기로':'지출계획표 최대화'}
      >
       {maximized?<Minimize2 size={15} aria-hidden="true"/>:<Maximize2 size={15} aria-hidden="true"/>}
       {maximized?'원래 크기':'최대화'}
      </Button>
      <DialogClose asChild>
       <Button
        ref={closeButtonRef} type="button" variant="outline" size="sm"
        aria-label={privateText(`${expandedPlan?.business.name??''} 지출계획표 닫기`)}
       >닫기</Button>
      </DialogClose>
     </div>
    </DialogHeader>
    <div className="cash-worksheet-dialog-body">
     {expandedPlan&&businessWorksheet(expandedPlan,true)}
    </div>
   </DialogContent>
  </Dialog>
 </>;
}
