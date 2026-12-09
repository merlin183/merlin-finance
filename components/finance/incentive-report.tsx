"use client";

import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {Plus,RefreshCw} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {calculateIncentiveSettlement,incentiveRowSchema,type IncentivePeriod,type IncentiveRow} from '@/lib/finance/incentive-settlement';
import {calendarMonthRange} from '@/lib/finance/transaction-calendar';
import {addDays,today} from '@/lib/finance/format';
import {Panel,Picker} from './common';
import {FinancialInput,FinancialText,FinancialTextarea,FinancialValue,useFinancialVisibility} from './financial-visibility';
import './incentive-report.css';

type Envelope={businessName:string;periods:IncentivePeriod[];version:number};
type Editing={period:IncentivePeriod;version:number;row?:IncentiveRow};
class IncentiveRequestError extends Error{
 constructor(message:string,readonly status:number){super(message);}
}

function amount(value:number|{decimal:string}|null|undefined){
 if(value===null||value===undefined)return '자료 없음';
 const text=typeof value==='number'?String(value):value.decimal;
 const [integer,fraction='']=text.split('.');
 const significant=fraction.replace(/0+$/,'');
 return integer.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(significant?`.${significant}`:'');
}
const percent=(basisPoints:number)=>`${basisPoints/100}%`;
const statusLabel=(status:IncentiveRow['status'])=>status==='reviewed'?'자료 검토됨':'초안';

async function request(body?:{version:number;periodId:string;rows:IncentiveRow[]},signal?:AbortSignal):Promise<Envelope>{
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
 const {period,row,version}=editing;
 const nextFrom=period.rows.length?addDays([...period.rows].sort((a,b)=>a.to.localeCompare(b.to)).at(-1)!.to,1):period.from;
 const maxDate=period.to<today()?period.to:today();
 const defaultFrom=nextFrom<=maxDate?nextFrom:period.from;
 const defaultTo=calendarMonthRange(defaultFrom.slice(0,7)).to;
 const [from,setFrom]=useState(row?.from??defaultFrom),[to,setTo]=useState(row?.to??(defaultTo<maxDate?defaultTo:maxDate));
 const [revenue,setRevenue]=useState(row?.revenue??''),[costs,setCosts]=useState(row?String(row.eligibleCosts):'');
 const [status,setStatus]=useState<IncentiveRow['status']>(row?.status??'draft');
 const [source,setSource]=useState(row?.source??''),[note,setNote]=useState(row?.note??'');
 const [saving,setSaving]=useState(false),[error,setError]=useState(''),[conflict,setConflict]=useState(false);
 const busy=useRef(false),alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const gross=row?.revenueBasis?.kind==='gross-vat-inclusive';
 const draft={...row,id:row?.id??'new',from,to,revenue,eligibleCosts:Number(costs),status,source:source.trim(),note:note.trim()};
 const overlaps=period.rows.some(item=>item.id!==row?.id&&item.from<=to&&item.to>=from);
 const valid=from>=period.from&&to<=maxDate&&!overlaps&&/^\d+$/.test(costs)&&incentiveRowSchema.safeParse(draft).success;
 async function save(event:FormEvent){
  event.preventDefault();if(!valid||busy.current||!amountsVisible||conflict)return;
  busy.current=true;setSaving(true);setError('');
  const updated:IncentiveRow={...draft,id:row?.id??crypto.randomUUID()};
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
  <DialogHeader><DialogTitle>{row?'월별 내역 수정':'월별 내역 추가'}</DialogTitle><DialogDescription>매출과 인정 비용의 근거를 기록합니다. 계약 비율·급여 기준은 변경하지 않습니다.</DialogDescription></DialogHeader>
  <form onSubmit={event=>void save(event)}>
   <fieldset disabled={saving}>
    <div className="incentive-editor-dates"><label>시작일<Input type="date" aria-label="정산 내역 시작일" min={period.from} max={maxDate} value={from} onChange={event=>setFrom(event.target.value)}/></label><label>종료일<Input type="date" aria-label="정산 내역 종료일" min={period.from} max={maxDate} value={to} onChange={event=>setTo(event.target.value)}/></label></div>
    <label>{gross?'매출 원본 · 부가세 포함':'R 귀속 매출 · 부가세 제외'}<FinancialInput aria-label={gross?'부가세 포함 원본 매출':'부가세 제외 귀속 매출'} inputMode="decimal" value={revenue} onChange={event=>setRevenue(event.target.value)}/></label>
    {gross&&<p className="incentive-editor-help">기존 원본의 부가세 포함 기준을 유지합니다. 산출 시 <FinancialValue value={percent(row!.revenueBasis!.vatBps)}/> 부가세를 분리합니다.</p>}
    <label>E 인정 비용 · 원<FinancialInput aria-label="인정 비용" inputMode="numeric" value={costs} onChange={event=>setCosts(event.target.value)}/></label>
    <label>자료 확인 상태<select aria-label="자료 확인 상태" value={status} onChange={event=>setStatus(event.target.value as IncentiveRow['status'])}><option value="draft">초안</option><option value="reviewed">자료 검토됨</option></select></label>
    <label>자료 출처<FinancialTextarea aria-label="정산 자료 출처" value={source} onChange={event=>setSource(event.target.value)} maxLength={500} rows={2}/></label>
    <label>누락·확인 사항<FinancialTextarea aria-label="정산 누락 및 확인 사항" value={note} onChange={event=>setNote(event.target.value)} maxLength={2000} rows={3}/></label>
   </fieldset>
   {error&&<p className="incentive-error" role="alert"><FinancialText value={error}/></p>}
   {!amountsVisible&&<p className="incentive-editor-help">금액 표시를 켜면 수정·저장할 수 있습니다.</p>}
   <div className="incentive-editor-actions"><Button type="button" variant="outline" disabled={saving} onClick={onClose}>닫기</Button><Button type="submit" disabled={!valid||saving||conflict||!amountsVisible}>{saving?'저장 중…':'내역 저장'}</Button></div>
  </form>
 </DialogContent></Dialog>;
}

export function IncentivePeriodReport({period,onEdit}:{period:IncentivePeriod;onEdit?:(row?:IncentiveRow)=>void}){
 const {amountsVisible}=useFinancialVisibility();
 const calculation=useMemo(()=>{try{return {result:calculateIncentiveSettlement(period),error:''};}catch{return {result:null,error:'정산 기간과 입력 자료를 확인해주세요.'};}},[period]);
 const result=calculation.result;
 if(!result)return <p className="incentive-error" role="alert">{calculation.error}</p>;
 const cards=[{key:'R',label:'귀속 매출',value:result.totals.revenue,note:'부가세 제외'},{key:'E',label:'인정 비용',value:result.totals.eligibleCosts,note:'입력한 인정 비용'},{key:'Q',label:'차감 후 이익',value:result.totals.profit,note:'R − E'},{key:'P',label:'배분 기준액',value:result.totals.distributableBase,note:null}];
 return <>
  <div className="incentive-period-heading">
   <p><time dateTime={period.from}>{period.from}</time> ~ <time dateTime={period.to}>{period.to}</time><span>지급 기준일 {period.paymentDueDate}</span></p>
   <span className="incentive-draft-label">관리용 산출 · 지급 확정 전</span>
  </div>
  <div className="incentive-cards">
   {cards.map(card=><section key={card.key}>
    <h3><span>{card.key}</span> {card.label}</h3>
    <strong><FinancialValue value={amount(card.value)}/>{card.value!==null&&<small>원</small>}</strong>
    <p>{card.note??<>양수 이익 × <FinancialValue value={percent(period.basisBps)}/></>}</p>
   </section>)}
  </div>
  <div className="incentive-coverage" role="status">
   {!result.coverage.hasData?<p>입력된 산출 자료가 없습니다. 미등록 금액을 0원으로 계산하지 않습니다.</p>:<>
    <p>입력된 자료 {result.coverage.through??'—'}까지{result.coverage.complete?' · 기간 전체 입력':' · 일부 기간 입력'}{result.coverage.draftRowIds.length>0&&' · 초안 포함'}</p>
    {result.coverage.reviewedThrough&&<p>자료 검토 {result.coverage.reviewedThrough}까지</p>}
   </>}
   {result.coverage.missingRanges.length>0&&<p>미입력 기간: {result.coverage.missingRanges.map(item=>`${item.from} ~ ${item.to}`).join(' / ')}</p>}
  </div>
  <Panel title="개인별 산출" subtitle="월 급여 기준과 개인 인센티브를 구분합니다.">
   <div className="incentive-table-scroll" role="region" tabIndex={0} aria-label="개인별 인센티브 산출표">
    <table>
     <thead><tr><th scope="col">대상</th><th scope="col">월 급여 기준</th><th scope="col">개인 비율</th><th scope="col">개인 인센티브</th><th scope="col">팀 배분</th></tr></thead>
     <tbody>{result.people.map(person=><tr key={person.id}>
      <th scope="row"><FinancialText value={person.label}/></th>
      <td><FinancialValue value={person.monthlySalary===undefined?'미등록':amount(person.monthlySalary)}/></td>
      <td><FinancialValue value={percent(person.personalBps)}/></td>
      <td><FinancialValue value={amount(person.personalAmount)}/></td>
      <td>{person.teamAmount===null?'미정':<FinancialValue value={amount(person.teamAmount)}/>}</td>
     </tr>)}</tbody>
    </table>
   </div>
   <div className="incentive-team-total">
    <div><span>팀 전체 재원 · P × <FinancialValue value={percent(period.teamBps)}/></span><strong><FinancialValue value={amount(result.totals.teamPoolAmount)}/>{result.totals.teamPoolAmount!==null&&'원'}</strong></div>
    <div><span>개인 인센티브 + 팀 재원 합계</span><strong><FinancialValue value={amount(result.totals.totalAllocation)}/>{result.totals.totalAllocation!==null&&'원'}</strong></div>
    <p>개인별 팀 배분은 승인된 내역이 없으면 미정으로 표시합니다.</p>
   </div>
  </Panel>
  <Panel title="월별 산출 내역" action={onEdit?<Button type="button" size="sm" disabled={!amountsVisible} onClick={()=>onEdit()}><Plus size={15}/>월별 내역 추가</Button>:undefined}>
   <div className="incentive-table-scroll" role="region" tabIndex={0} aria-label="월별 정산 근거 내역">
    <table>
     <thead><tr><th scope="col">귀속 기간</th><th scope="col">R 매출</th><th scope="col">E 인정 비용</th><th scope="col">Q 이익</th><th scope="col">자료 상태·근거</th>{onEdit&&<th scope="col">수정</th>}</tr></thead>
     <tbody>{result.rows.length?result.rows.map(row=><tr key={row.id}>
      <th scope="row"><time dateTime={row.from}>{row.from}</time><small>~ {row.to}</small></th>
      <td><FinancialValue value={amount(row.revenue)}/></td>
      <td><FinancialValue value={amount(row.eligibleCosts)}/></td>
      <td><FinancialValue value={amount(row.profit)}/></td>
      <td className="incentive-source-cell">
       <span className={row.status==='draft'?'incentive-status-draft':'incentive-status-reviewed'}>{statusLabel(row.status)}</span>
       <details>
        <summary>출처·확인 사항</summary>
        <p><FinancialText value={row.source}/></p>
        {row.note&&<p><FinancialText value={row.note}/></p>}
        {period.rows.find(item=>item.id===row.id)?.revenueBasis&&<p>부가세 포함 원본에서 분리한 매출입니다.</p>}
       </details>
      </td>
      {onEdit&&<td><Button type="button" variant="outline" size="sm" disabled={!amountsVisible} onClick={()=>onEdit(period.rows.find(item=>item.id===row.id))}>수정</Button></td>}
     </tr>):<tr><td colSpan={onEdit?6:5}>등록된 내역이 없습니다.</td></tr>}</tbody>
    </table>
   </div>
  </Panel>
 </>;
}

export function IncentiveReportView(){
 const [data,setData]=useState<Envelope|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[forbidden,setForbidden]=useState(false);
 const [periodId,setPeriodId]=useState(''),[editing,setEditing]=useState<Editing|null>(null);
 const sequence=useRef(0);
 const load=useCallback(async(signal?:AbortSignal)=>{
  const current=++sequence.current;setLoading(true);setError('');
  try{const result=await request(undefined,signal);if(!signal?.aborted&&sequence.current===current){setData(result);setForbidden(false);}}
  catch(cause){if(!signal?.aborted&&sequence.current===current){setError(cause instanceof Error?cause.message:'정산 자료를 불러오지 못했습니다.');if(cause instanceof IncentiveRequestError&&(cause.status===401||cause.status===403)){setForbidden(cause.status===403);setData(null);setEditing(null);}}}
  finally{if(!signal?.aborted&&sequence.current===current)setLoading(false);}
 },[]);
 useEffect(()=>{
  const controller=new AbortController(),requests=sequence;
  void Promise.resolve().then(()=>{if(!controller.signal.aborted)return load(controller.signal);});
  return()=>{controller.abort();requests.current++;};
 },[load]);
 const currentDate=today();
 const period=data?.periods.find(item=>item.id===periodId)??data?.periods.find(item=>item.from<=currentDate&&item.to>=currentDate)??data?.periods[0];
 return <div className="incentive-report">
  <Panel title={data?`${data.businessName} · 인센티브 정산`:'인센티브 정산'} action={<div className="incentive-toolbar">{period&&data&&<Picker label="정산 기간" value={period.id} onChange={setPeriodId} options={data.periods.map(item=>({value:item.id,label:item.label}))}/>}<Button type="button" variant="outline" size="sm" disabled={loading} onClick={()=>void load()}><RefreshCw size={15} className={loading?'animate-spin':''}/>자료 다시 조회</Button></div>}>
   {loading&&!data?<p role="status">정산 자료를 불러오는 중…</p>:error?<p role="alert" className="incentive-error"><FinancialText value={error}/></p>:!period?<p>{forbidden?'이 자료를 볼 수 있는 계정으로 확인해주세요.':'등록된 정산 기간이 없습니다.'}</p>:<p className="incentive-intro">계약 기준과 입력 자료를 바탕으로 계산합니다. 급여·인센티브의 지급 승인을 뜻하지 않습니다.</p>}
  </Panel>
  {period&&data&&<IncentivePeriodReport period={period} onEdit={row=>setEditing({period,version:data.version,row})}/>}
  {editing&&<IncentiveRowEditor editing={editing} onClose={()=>setEditing(null)} onAccessDenied={status=>{sequence.current++;setData(null);setEditing(null);setLoading(false);setForbidden(status===403);setError(status===403?'인센티브 정산 자료에 접근 권한이 없습니다.':'로그인이 필요합니다.');}} onSaved={result=>{sequence.current++;setData(result);setError('');setLoading(false);setEditing(null);}}/>}
 </div>;
}
