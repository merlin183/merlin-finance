"use client";

import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {Plus,RefreshCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {insuranceAdvanceId,insuranceAdvanceMonth,insuranceAdvanceRowMonth,recognizedInsuranceAdvanceMonths,type IncentiveBankEvidence} from '@/lib/finance/incentive-bank-review';
import {calculateIncentiveSettlement,incentiveRowSchema,type IncentiveAdjustment,type IncentivePeriod,type IncentiveRow,type IncentiveSettlementResult} from '@/lib/finance/incentive-settlement';
import {calendarMonthRange} from '@/lib/finance/transaction-calendar';
import {addDays,today} from '@/lib/finance/format';
import {Panel,Picker} from './common';
import {FinancialInput,FinancialText,FinancialTextarea,FinancialValue,useFinancialVisibility} from './financial-visibility';
import {IncentiveBankReview} from './incentive-bank-review';
import {IncentivePdfExport} from './incentive-pdf-export';
import {IncentiveRevisionHistory} from './incentive-revision-history';
import {formatIncentiveAmount as amount,MonthlyIncentiveAmount,MonthlyIncentiveBreakdownAmount} from './incentive-month-breakdown';
import './incentive-report.css';

type Envelope={businessName:string;periods:IncentivePeriod[];version:number};
type EditMode='adjustments';
type Editing={period:IncentivePeriod;version:number;row?:IncentiveRow;mode?:EditMode;periods?:readonly IncentivePeriod[]};
class IncentiveRequestError extends Error{
 constructor(message:string,readonly status:number){super(message);}
}

const percent=(basisPoints:number)=>`${basisPoints/100}%`;
const statusLabel=(status:IncentiveRow['status'])=>status==='reviewed'?'자료 검토됨':'초안';
const isBankAdjustment=(item:IncentiveAdjustment)=>item.id.startsWith('clobe-bank:');
const canExcludeAdjustment=(item:IncentiveAdjustment)=>item.kind==='cost'&&!isBankAdjustment(item);

function AdjustmentList({items,excludedIds,canEdit,onToggle,insuranceDesignation,onDesignate}:{
 items:IncentiveAdjustment[];excludedIds:ReadonlySet<string>;canEdit:boolean;onToggle:(id:string)=>void;
 insuranceDesignation:string|null;onDesignate?: (id:string)=>void;
}){
 return <ul className="incentive-adjustment-list">
  {items.map(item=>{
   const canExclude=canExcludeAdjustment(item);
   const excluded=canExclude&&excludedIds.has(item.id);
   const insurance=item.kind==='cost'&&!!insuranceAdvanceMonth(item.id);
   const designating=insuranceDesignation===item.id;
   return <li key={item.id}>
    <div className="flex-wrap">
     <span>{insurance?'4대보험 · 납부 전 반영':item.kind==='revenue'?'추가 매출':'추가 비용'}
      {excluded&&<span role="status"> · 제외 예정</span>}
      {designating&&<span role="status"> · 4대보험 납부 전 반영 예정</span>}
     </span>
     <strong><FinancialValue value={amount(item.amount)}/>원</strong>
     {isBankAdjustment(item)&&<span>은행 거래 반영</span>}
     {canExclude&&<Button type="button" variant="outline" size="xs" disabled={!canEdit||designating} onClick={()=>onToggle(item.id)}>
      {excluded?'제외 취소':'반영 제외'}
     </Button>}
     {onDesignate&&canExclude&&!insurance&&(!insuranceDesignation||designating)&&<Button type="button" variant="outline" size="xs" disabled={!canEdit||excluded} onClick={()=>onDesignate(item.id)}>
      {designating?'지정 취소':'4대보험 납부 전 반영'}
     </Button>}
    </div>
    {item.note&&<p><FinancialText value={item.note}/></p>}
   </li>;
  })}
 </ul>;
}

async function request(body?:{version:number;periodId:string;rows:IncentiveRow[];bankEvidence?:IncentiveBankEvidence},signal?:AbortSignal):Promise<Envelope>{
 const response=await fetch('/api/incentive-settlement',{method:body?'POST':'GET',cache:'no-store',signal,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 const result=await response.json().catch(()=>null) as (Envelope&{error?:string})|null;
 if(!response.ok){
  if(response.status===401)window.dispatchEvent(new Event('finance-auth-invalid'));
  throw new IncentiveRequestError(response.status===403?'인센티브 정산 자료에 접근 권한이 없습니다.':result?.error||'정산 자료를 불러오지 못했습니다.',response.status);
 }
 if(!result||!Array.isArray(result.periods)||!Number.isSafeInteger(result.version))throw new IncentiveRequestError('정산 자료 형식을 확인해주세요.',502);
 return result;
}

export function IncentiveRowEditor({editing,onClose,onSaved,onAccessDenied}:{editing:Editing;onClose:()=>void;onSaved:(result:Envelope)=>void;onAccessDenied?:(status:number)=>void}){
 const {amountsVisible}=useFinancialVisibility();
 const {period,row,version,mode}=editing;
 const addOnly=row!==undefined&&mode==='adjustments';
 const nextFrom=period.rows.length?addDays([...period.rows].sort((a,b)=>a.to.localeCompare(b.to)).at(-1)!.to,1):period.from;
 const maxDate=period.to<today()?period.to:today();
 const defaultFrom=nextFrom<=maxDate?nextFrom:period.from;
 const defaultTo=calendarMonthRange(defaultFrom.slice(0,7)).to;
 const [from,setFrom]=useState(row?.from??defaultFrom),[to,setTo]=useState(row?.to??(defaultTo<maxDate?defaultTo:maxDate));
 const [revenue,setRevenue]=useState(row?.revenue??''),[costs,setCosts]=useState(row?String(row.eligibleCosts):'');
 const [status,setStatus]=useState<IncentiveRow['status']>(row?.status??'draft');
 const [source,setSource]=useState(row?.source??''),[note,setNote]=useState(row?.note??'');
 const [extraRevenue,setExtraRevenue]=useState(''),[extraCost,setExtraCost]=useState(''),[extraNote,setExtraNote]=useState('');
 const [excludedIds,setExcludedIds]=useState<ReadonlySet<string>>(()=>new Set());
 const [insuranceDesignation,setInsuranceDesignation]=useState<string|null>(null);
 const [saving,setSaving]=useState(false),[error,setError]=useState(''),[conflict,setConflict]=useState(false);
 const busy=useRef(false),alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const gross=row?.revenueBasis?.kind==='gross-vat-inclusive';
 const draft:IncentiveRow=addOnly?row:{...row,id:row?.id??'new',from,to,revenue,eligibleCosts:Number(costs),status,source:source.trim(),note:note.trim()};
 const previousAdjustments=row?.adjustments??[];
 const retainedAdjustments=previousAdjustments.filter(item=>!canExcludeAdjustment(item)||!excludedIds.has(item.id));
 const insuranceMonth=addOnly?insuranceAdvanceRowMonth(row):undefined;
 const canDesignateInsurance=!!insuranceMonth&&!recognizedInsuranceAdvanceMonths(editing.periods??[period]).has(insuranceMonth);
 const insuranceTarget=canDesignateInsurance&&insuranceMonth&&retainedAdjustments.find(item=>item.id===insuranceDesignation&&canExcludeAdjustment(item)&&!insuranceAdvanceMonth(item.id));
 const addFields=[{kind:'revenue' as const,raw:extraRevenue.trim()},{kind:'cost' as const,raw:extraCost.trim()}].filter(item=>item.raw.length>0);
 const hasRoom=retainedAdjustments.length+addFields.length<=50;
 const hasAdjustmentChanges=addFields.length>0||retainedAdjustments.length<previousAdjustments.length||!!insuranceTarget;
 const validAdjustments=hasAdjustmentChanges&&hasRoom&&addFields.every(item=>/^[1-9]\d{0,12}$/.test(item.raw));
 const overlaps=period.rows.some(item=>item.id!==row?.id&&item.from<=to&&item.to>=from);
 const valid=(addOnly?validAdjustments:from>=period.from&&to<=maxDate&&!overlaps&&/^\d+$/.test(costs))&&incentiveRowSchema.safeParse(draft).success;
 function toggleExclusion(id:string){
  setExcludedIds(previous=>{
   const next=new Set(previous);
   if(next.has(id))next.delete(id);
   else next.add(id);
   return next;
  });
 }
 async function save(event:FormEvent){
  event.preventDefault();if(!valid||busy.current||!amountsVisible||conflict)return;
  const updated:IncentiveRow={...draft,id:row?.id??crypto.randomUUID()};
  if(addOnly){
   const adjustments=retainedAdjustments.map(item=>insuranceMonth&&item===insuranceTarget?{...item,id:insuranceAdvanceId(insuranceMonth)}:item);
   updated.adjustments=[...adjustments,...addFields.map(({kind,raw})=>({id:crypto.randomUUID(),kind,amount:Number(raw),note:extraNote.trim()}))];
  }
  if(!incentiveRowSchema.safeParse(updated).success){setError('입력 금액과 추가 내역의 메모를 확인해주세요.');return;}
  busy.current=true;setSaving(true);setError('');
  const rows=row?period.rows.map(item=>item.id===row.id?updated:item):[...period.rows,updated];
  try{const result=await request({version,periodId:period.id,rows});if(alive.current)onSaved(result);}
  catch(cause){if(alive.current){
   if(cause instanceof IncentiveRequestError&&(cause.status===401||cause.status===403)){onAccessDenied?.(cause.status);return;}
   setConflict(cause instanceof IncentiveRequestError&&cause.status===409);
   setError(cause instanceof IncentiveRequestError&&cause.status===409?'다른 관리자가 자료를 수정했습니다. 입력 내용을 확인하고 창을 닫은 뒤 최신 자료를 다시 조회해주세요.':cause instanceof Error?cause.message:'저장하지 못했습니다.');
  }}
  finally{busy.current=false;if(alive.current)setSaving(false);}
 }
 return <Dialog open onOpenChange={open=>{if(!open&&!busy.current)onClose();}}><DialogContent className="incentive-editor" onEscapeKeyDown={event=>{if(saving)event.preventDefault();}} onInteractOutside={event=>{if(saving)event.preventDefault();}}>
  <DialogHeader>
   <DialogTitle>{addOnly?'매출·비용 추가':row?'월별 내역 수정':'월별 내역 추가'}</DialogTitle>
   <DialogDescription>{addOnly?<><time dateTime={row.from}>{row.from}</time> ~ <time dateTime={row.to}>{row.to}</time> 정산에 저장한 추가·제외 내역을 반영합니다.</>:'매출과 인정 비용의 근거를 기록합니다.'}</DialogDescription>
  </DialogHeader>
  <form onSubmit={event=>void save(event)}>
   {addOnly?<fieldset disabled={saving}>
    <div className="incentive-editor-dates">
     <label>추가 매출 · 부가세 제외<FinancialInput aria-describedby="incentive-adjustment-guide" inputMode="numeric" value={extraRevenue} onChange={event=>setExtraRevenue(event.target.value)}/></label>
     <label>추가 비용 · 원<FinancialInput aria-describedby="incentive-adjustment-guide" inputMode="numeric" value={extraCost} onChange={event=>setExtraCost(event.target.value)}/></label>
    </div>
    <p id="incentive-adjustment-guide" className="incentive-editor-help">추가할 금액을 원 단위 양수로 입력하세요.</p>
    <label>추가 내역 메모<FinancialTextarea value={extraNote} onChange={event=>setExtraNote(event.target.value)} maxLength={500} rows={2}/></label>
    {!hasRoom&&<p className="incentive-error" role="status">이 기간에는 추가 내역을 최대 50건까지 저장할 수 있습니다.</p>}
    {previousAdjustments.length>0&&<section className="incentive-existing-adjustments">
     <h3>이미 반영된 추가 금액</h3>
     <AdjustmentList items={previousAdjustments} excludedIds={excludedIds} canEdit={amountsVisible&&!conflict} onToggle={toggleExclusion}
      insuranceDesignation={insuranceDesignation} onDesignate={canDesignateInsurance?id=>setInsuranceDesignation(previous=>previous===id?null:id):undefined}/>
    </section>}
   </fieldset>:<fieldset disabled={saving}>
    <div className="incentive-editor-dates"><label>시작일<Input type="date" aria-label="정산 내역 시작일" min={period.from} max={maxDate} value={from} onChange={event=>setFrom(event.target.value)}/></label><label>종료일<Input type="date" aria-label="정산 내역 종료일" min={period.from} max={maxDate} value={to} onChange={event=>setTo(event.target.value)}/></label></div>
    <label>{gross?'매출 원본 · 부가세 포함':'R 귀속 매출 · 부가세 제외'}<FinancialInput aria-label={gross?'부가세 포함 원본 매출':'부가세 제외 귀속 매출'} inputMode="decimal" value={revenue} onChange={event=>setRevenue(event.target.value)}/></label>
    {gross&&<p className="incentive-editor-help">기존 원본의 부가세 포함 기준을 유지합니다. 산출 시 <FinancialValue value={percent(row!.revenueBasis!.vatBps)}/> 부가세를 분리합니다.</p>}
    <label>E 인정 비용 · 원<FinancialInput aria-label="인정 비용" inputMode="numeric" value={costs} onChange={event=>setCosts(event.target.value)}/></label>
    <label>자료 확인 상태<select aria-label="자료 확인 상태" value={status} onChange={event=>setStatus(event.target.value as IncentiveRow['status'])}><option value="draft">초안</option><option value="reviewed">자료 검토됨</option></select></label>
    <label>자료 출처<FinancialTextarea aria-label="정산 자료 출처" value={source} onChange={event=>setSource(event.target.value)} maxLength={500} rows={2}/></label>
    <label>누락·확인 사항<FinancialTextarea aria-label="정산 누락 및 확인 사항" aria-describedby="incentive-note-help" value={note} onChange={event=>setNote(event.target.value)} maxLength={2000} rows={3}/></label>
    <p id="incentive-note-help" className="incentive-editor-help">줄 앞에 ‘반영 중 · ’ 또는 ‘반영 보류 · ’를 쓰면 확인 대기 목록에 표시됩니다. 메모는 계산에 영향을 주지 않습니다.</p>
   </fieldset>}
   {error&&<p className="incentive-error" role="alert"><FinancialText value={error}/></p>}
   {!amountsVisible&&<p className="incentive-editor-help">금액 표시를 켜면 수정·저장할 수 있습니다.</p>}
   <div className="incentive-editor-actions"><Button type="button" variant="outline" disabled={saving} onClick={onClose}>닫기</Button><Button type="submit" disabled={!valid||saving||conflict||!amountsVisible}>{saving?'저장 중…':'내역 저장'}</Button></div>
  </form>
 </DialogContent></Dialog>;
}

function ReportWon({value}:{value:number|null}){
 return value===null?'자료 없음':<><FinancialValue value={amount(value)}/>원</>;
}

const hasTeamShares=(result:IncentiveSettlementResult)=>result.people.every(person=>person.teamShareBps!==undefined);

function PersonalPayoutReport({result,teamBps}:{result:IncentiveSettlementResult;teamBps:number}){
 const {period,people,totals}=result;
 const assigned=hasTeamShares(result);
 return <Panel title="개인별 지급 예상액" subtitle={`계약 기간 ${period.from} ~ ${period.to}`}>
  <div className="incentive-table-scroll incentive-personal-table" data-team-assigned={assigned||undefined} role="region" tabIndex={0} aria-label="계약 기간 개인별 지급 예상 인센티브">
   <table>
    <thead><tr>
     <th scope="col">대상</th>
     {assigned?<><th scope="col">지급 예상액<small>개인 + 팀</small></th>
      <th scope="col">개인분<small>배분 기준액 대비</small></th>
      <th scope="col">팀 배분액<small>배분 기준액 대비</small></th></>:<th scope="col">개인 인센티브</th>}
     <th scope="col">월 급여<small>참고</small></th>
     {!assigned&&<th scope="col">계약 비율<small>참고</small></th>}
    </tr></thead>
    <tbody>{people.map(person=><tr key={person.id}>
     <th scope="row"><FinancialText value={person.label}/></th>
     <td><strong><ReportWon value={person.totalAmount}/></strong></td>
     {person.teamShareBps!==undefined&&<>
      <td><ReportWon value={person.personalAmount}/><small><FinancialValue value={percent(person.personalBps)}/></small></td>
      <td><ReportWon value={person.teamAmount}/><small><FinancialValue value={percent(person.teamShareBps)}/></small></td>
     </>}
     <td>{person.monthlySalary===undefined?'미등록':<ReportWon value={person.monthlySalary}/>}</td>
     {!assigned&&<td><FinancialValue value={percent(person.personalBps)}/></td>}
    </tr>)}</tbody>
    <tfoot><tr>
     <th scope="row">{assigned?'합계':'개인 지급 예상 합계'}</th>
     <td><strong><ReportWon value={assigned?totals.totalAllocation:totals.personalTotal}/></strong></td>
     {assigned?<><td><ReportWon value={totals.personalTotal}/></td>
      <td><ReportWon value={totals.teamPoolAmount}/><small><FinancialValue value={percent(teamBps)}/></small></td>
      <td/></>:<td colSpan={2}/>}
    </tr></tfoot>
   </table>
  </div>
  {!assigned&&<div className="incentive-panel-body incentive-team-total">
   <div>
    <div>팀 전체 재원<small>개인 배분 미정 · 계약 비율 <FinancialValue value={percent(teamBps)}/></small></div>
    <strong><ReportWon value={totals.teamPoolAmount}/></strong>
   </div>
  </div>}
 </Panel>;
}

function MonthlyAllocationCell({change,amountsVisible}:{change:string;amountsVisible:boolean}){
 const value=BigInt(change);
 return <td className="incentive-monthly-allocation-amount">
  <strong className={amountsVisible&&value<0?'incentive-negative':undefined}>
   <FinancialValue value={`${value>0?'+':''}${amount(value)}`}/>
  </strong>
 </td>;
}

function MonthlyAllocationReport({result,amountsVisible}:{result:IncentiveSettlementResult;amountsVisible:boolean}){
 const months=result.monthlyAllocations;
 if(!months.length)return null;
 const sourceRows=new Map(result.rows.map(row=>[row.id,row]));
 const rowsByMonth=new Map(months.map(month=>[month.month,month.rowIds.flatMap(id=>sourceRows.get(id)??[])]));
 return <Panel title="월별 인센티브 증감" subtitle="단위 원 · 개인별 월 증감의 합이 계약 기간 지급 예상액입니다.">
  <div className="incentive-table-scroll incentive-allocation-table" role="region" tabIndex={0} aria-label="월별 손익과 개인 인센티브 증감 비교">
   <table>
    <thead><tr>
     <th scope="col">구분</th>
     {months.map(month=><th key={month.month} scope="col">
      <strong>{month.month.slice(0,4)}년 {Number(month.month.slice(5))}월</strong>
      <small><time dateTime={month.through}>{month.through.slice(5).replace('-','.')}</time>까지</small>
      {month.includesEarlierMonth&&<small>여러 달에 걸친 자료 포함</small>}
     </th>)}
    </tr></thead>
    <tbody className="incentive-monthly-financials">
     <tr><th scope="row">매출<small>부가세 제외</small></th>
      {months.map(month=><td key={month.month}>
       <MonthlyIncentiveBreakdownAmount month={month} rows={rowsByMonth.get(month.month)??[]} kind="revenue"/>
      </td>)}
     </tr>
     <tr><th scope="row">인정 비용</th>
      {months.map(month=><td key={month.month}>
       <MonthlyIncentiveBreakdownAmount month={month} rows={rowsByMonth.get(month.month)??[]} kind="cost"/>
      </td>)}
     </tr>
     <tr><th scope="row">차감 후 이익</th>
      {months.map(month=>{
       const profit=amount(month.profit);
       return <td key={month.month} className={amountsVisible&&profit.startsWith('-')?'incentive-negative':undefined}>
        <FinancialValue value={profit}/>
       </td>;
      })}
     </tr>
    </tbody>
    <tbody>
     {result.people.map((person,index)=><tr key={person.id}>
      <th scope="row"><FinancialText value={person.label}/></th>
      {months.map(month=><MonthlyAllocationCell key={month.month} change={month.personal[index].change} amountsVisible={amountsVisible}/>)}
     </tr>)}
    </tbody>
    <tfoot><tr><th scope="row">팀 재원 증감{hasTeamShares(result)&&<small>개인별 금액에 포함</small>}</th>
     {months.map(month=><MonthlyAllocationCell key={month.month} change={month.team.change} amountsVisible={amountsVisible}/>)}
    </tr></tfoot>
   </table>
  </div>
 </Panel>;
}

// Only split explicitly marked notes for display. The editor and calculation use the original row.
function splitReviewNote(note:string){
 const pending:{included:boolean;text:string}[]=[];
 const other=note.split(/\r?\n/).filter(line=>{
  const match=/^(반영 중|반영 보류) · (.+)$/.exec(line);
  if(!match||!match[2].trim())return true;
  pending.push({included:match[1]==='반영 중',text:match[2].trim()});
  return false;
 });
 return {pending,note:pending.length?other.join('\n').trim():note};
}

export function IncentivePeriodReport({period,version,onEdit,bankReview}:{period:IncentivePeriod;version?:number;onEdit?:(row?:IncentiveRow,mode?:EditMode)=>void;bankReview?:ReactNode}){
 const {amountsVisible}=useFinancialVisibility();
 const calculation=useMemo(()=>{try{return {result:calculateIncentiveSettlement(period),error:''};}catch{return {result:null,error:'정산 기간과 입력 자료를 확인해주세요.'};}},[period]);
 const result=calculation.result;
 if(!result)return <p className="incentive-error" role="alert">{calculation.error}</p>;
 const cards=[{key:'R',label:'매출 총액',value:result.totals.revenue,note:'귀속 매출 · 부가세 제외'},{key:'E',label:'비용 총액',value:result.totals.eligibleCosts,note:'인정 비용'},{key:'Q',label:'차감 후 이익',value:result.totals.profit,note:'R − E'},{key:'P',label:'배분 기준액',value:result.totals.distributableBase,note:null}];
 const sourceById=new Map(period.rows.map(row=>[row.id,row]));
 const displayRows=result.rows.map(row=>({...row,...splitReviewNote(row.note)}));
 return <>
  <div className="incentive-period-heading">
   <p><time dateTime={period.from}>{period.from}</time> ~ <time dateTime={period.to}>{period.to}</time><span>지급 기준일 {period.paymentDueDate}</span></p>
   <span className="incentive-draft-label">관리용 산출 · 지급 확정 전</span>
  </div>
  <div className="incentive-coverage" role="status">
   <p className="incentive-coverage-basis"><span>자료 기준일 <strong>{result.coverage.latestSourceDate?<time dateTime={result.coverage.latestSourceDate}>{result.coverage.latestSourceDate}</time>:'자료 없음'}</strong></span>
    {version!==undefined&&<span>정산 버전 <strong>{version}</strong></span>}
   </p>
   {!result.coverage.hasData?<p>입력된 산출 자료가 없습니다. 미등록 금액을 0원으로 계산하지 않습니다.</p>:<>
    <p>{result.coverage.complete?'기간 전체 입력':'일부 기간 입력'}{result.coverage.through&&result.coverage.through!==result.coverage.latestSourceDate&&` · 연속 입력 ${result.coverage.through}까지`}{result.coverage.draftRowIds.length>0&&' · 초안 포함'}</p>
    {result.coverage.reviewedThrough&&<p>자료 검토 {result.coverage.reviewedThrough}까지</p>}
   </>}
   {result.coverage.missingRanges.length>0&&<p>미입력 기간: {result.coverage.missingRanges.map(item=>`${item.from} ~ ${item.to}`).join(' / ')}</p>}
  </div>
  <PersonalPayoutReport result={result} teamBps={period.teamBps}/>
  <MonthlyAllocationReport result={result} amountsVisible={amountsVisible}/>
  <div className="incentive-cards">
   {cards.map(card=><section key={card.key}>
    <h3><span>{card.key}</span> {card.label}</h3>
    <strong><FinancialValue value={amount(card.value)}/>{card.value!==null&&<small>원</small>}</strong>
    <p>{card.note??<>양수 이익 × <FinancialValue value={percent(period.basisBps)}/></>}</p>
   </section>)}
  </div>
  {displayRows.some(row=>row.pending.length>0)&&<Panel title="확인 대기" className="incentive-pending">
   <ul className="incentive-panel-body">
    {displayRows.flatMap(row=>row.pending.map((item,index)=><li key={`${row.id}:${index}`}>
     <time dateTime={row.from.slice(0,7)}>{row.from.slice(0,4)}년 {Number(row.from.slice(5,7))}월</time>
     <span className={item.included?'is-included':'is-deferred'}>{item.included?'비용 포함':'반영 보류'}</span>
     <span><FinancialText value={item.text}/></span>
    </li>))}
   </ul>
  </Panel>}
  <Panel title="월별 산출 내역" action={onEdit?<Button type="button" size="sm" disabled={!amountsVisible} onClick={()=>onEdit()}><Plus size={15}/>월별 내역 추가</Button>:undefined}>
   <div className="incentive-table-scroll incentive-monthly-table" role="region" tabIndex={0} aria-label="월별 정산 근거 내역">
    <table>
     <thead><tr><th scope="col">귀속 기간</th><th scope="col">매출 총액</th><th scope="col">비용 총액</th><th scope="col">차감 후 이익</th><th scope="col">자료 상태·근거</th>{onEdit&&<th scope="col">내역 관리</th>}</tr></thead>
     <tbody>{displayRows.length?displayRows.map(row=><tr key={row.id}>
      <th scope="row"><time dateTime={row.from}>{row.from}</time><small>~ {row.to}</small></th>
      <td><MonthlyIncentiveAmount kind="revenue" row={row}/></td>
      <td><MonthlyIncentiveAmount kind="cost" row={row}/></td>
      <td><div className="incentive-monthly-total"><span className="incentive-mobile-label">차감 후 이익</span><FinancialValue value={amount(row.profit)}/></div></td>
      <td className="incentive-source-cell">
       <span className={row.status==='draft'?'incentive-status-draft':'incentive-status-reviewed'}>{statusLabel(row.status)}</span>
       <details>
        <summary>출처·확인 사항</summary>
        <p><FinancialText value={row.source}/></p>
        {row.note&&<p><FinancialText value={row.note}/></p>}
        {sourceById.get(row.id)?.revenueBasis&&<p>부가세 포함 원본에서 분리한 매출입니다.</p>}
       </details>
      </td>
      {onEdit&&<td>
       <div className="incentive-row-actions">
        <Button type="button" variant="outline" size="sm" disabled={!amountsVisible} onClick={()=>onEdit(sourceById.get(row.id),'adjustments')}><Plus size={14}/>매출·비용 추가</Button>
        <Button type="button" variant="ghost" size="sm" disabled={!amountsVisible} onClick={()=>onEdit(sourceById.get(row.id))}>수정</Button>
       </div>
      </td>}
     </tr>):<tr><td colSpan={onEdit?6:5}>등록된 내역이 없습니다.</td></tr>}</tbody>
    </table>
   </div>
  </Panel>
  {bankReview}
 </>;
}

export function IncentiveReportView(){
 const [data,setData]=useState<Envelope|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[forbidden,setForbidden]=useState(false);
 const [periodId,setPeriodId]=useState(''),[editing,setEditing]=useState<Editing|null>(null);
 const sequence=useRef(0);
 const denyAccess=useCallback((status:number)=>{
  sequence.current++;setData(null);setEditing(null);setLoading(false);setForbidden(status===403);
  setError(status===403?'인센티브 정산 자료에 접근 권한이 없습니다.':'로그인이 필요합니다.');
 },[]);
 const acceptBook=(result:Envelope)=>{sequence.current++;setData(result);setError('');setLoading(false);setEditing(null);};
 const load=useCallback(async(signal?:AbortSignal)=>{
  const current=++sequence.current;setLoading(true);setError('');
  try{const result=await request(undefined,signal);if(!signal?.aborted&&sequence.current===current){setData(result);setForbidden(false);}}
  catch(cause){if(!signal?.aborted&&sequence.current===current){
   if(cause instanceof IncentiveRequestError&&(cause.status===401||cause.status===403))denyAccess(cause.status);
   else setError(cause instanceof Error?cause.message:'정산 자료를 불러오지 못했습니다.');
  }}
  finally{if(!signal?.aborted&&sequence.current===current)setLoading(false);}
 },[denyAccess]);
 useEffect(()=>{
  const controller=new AbortController(),requests=sequence;
  void Promise.resolve().then(()=>{if(!controller.signal.aborted)return load(controller.signal);});
  return()=>{controller.abort();requests.current++;};
 },[load]);
 const currentDate=today();
 const period=data?.periods.find(item=>item.id===periodId)??data?.periods.find(item=>item.from<=currentDate&&item.to>=currentDate)??data?.periods[0];
 return <div className="incentive-report">
  <Panel title={data?`${data.businessName} · 인센티브 정산`:'인센티브 정산'} action={<div className="incentive-toolbar">{period&&data&&<>
   <Picker label="정산 기간" value={period.id} onChange={setPeriodId} options={data.periods.map(item=>({value:item.id,label:item.label}))}/>
   <IncentivePdfExport key={`${period.id}:${data.version}`} businessName={data.businessName} period={period} disabled={loading||!!error}/>
   <IncentiveRevisionHistory periodId={period.id} version={data.version} disabled={loading||!!error} onAccessDenied={denyAccess}/>
  </>}<Button type="button" variant="outline" size="sm" disabled={loading} onClick={()=>void load()}><RefreshCw size={15} className={loading?'animate-spin':''}/>자료 다시 조회</Button></div>}>
   <div className="incentive-panel-body incentive-intro">
    {loading&&!data?<p role="status">정산 자료를 불러오는 중…</p>:error?<p role="alert" className="incentive-error"><FinancialText value={error}/></p>:!period?<p>{forbidden?'이 자료를 볼 수 있는 계정으로 확인해주세요.':'등록된 정산 기간이 없습니다.'}</p>:<p>계약 기준과 입력 자료를 바탕으로 계산합니다. 급여·인센티브의 지급 승인을 뜻하지 않습니다.</p>}
   </div>
  </Panel>
  {period&&data&&<IncentivePeriodReport period={period} version={data.version} onEdit={(row,mode)=>setEditing({period,periods:data.periods,version:data.version,row,mode})} bankReview={
   <IncentiveBankReview key={period.id} period={period} periods={data.periods} version={data.version} onAccessDenied={denyAccess} onSave={async(version,rows,bankEvidence)=>{
    try{acceptBook(await request({version,periodId:period.id,rows,bankEvidence}));}
    catch(cause){
     if(cause instanceof IncentiveRequestError&&(cause.status===401||cause.status===403))denyAccess(cause.status);
     throw cause;
    }
   }}/>
  }/>}
  {editing&&<IncentiveRowEditor editing={editing} onClose={()=>setEditing(null)} onAccessDenied={denyAccess} onSaved={acceptBook}/>}
 </div>;
}
