"use client";

import {useCallback,useEffect,useRef,useState} from 'react';
import {ChevronRight,History} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle,DialogTrigger} from '@/components/ui/dialog';
import type {IncentiveHistoryResponse,IncentiveHistoryRevision,IncentiveHistoryRow} from '@/lib/finance/incentive-history';
import type {IncentiveExactAmount} from '@/lib/finance/incentive-settlement';
import {FinancialText,FinancialValue} from './financial-visibility';
import {formatIncentiveAmount as amount} from './incentive-month-breakdown';

type HistoryQuery={periodId:string;version:number;onAccessDenied?:(status:number)=>void};
type Money = number | IncentiveExactAmount | null;
type MoneyChange={label:string;before:Money;after:Money;key?:string};
const savedTime=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const changeLabels={added:'추가',removed:'제외',changed:'수정',updated:'수정',classification:'분류 변경'};
const evidenceLabels={source:'자료 출처',note:'확인 사항',status:'자료 상태',revenueBasis:'부가세 기준'};

function SavedTime({value}:{value:string}){
 return <time dateTime={value}>{savedTime.format(new Date(value))} KST</time>;
}

function DateRange({range}:{range:IncentiveHistoryRow['range']['after']}){
 return range?<><time dateTime={range.from}>{range.from}</time> ~ <time dateTime={range.to}>{range.to}</time></>:'없음';
}

function Amount({value}:{value:Money}){
 return value===null?'자료 없음':<FinancialValue value={amount(value)}/>;
}

function MoneyChanges({label,changes}:{label:string;changes:MoneyChange[]}){
 return <div className="incentive-history-table" role="region" aria-label={label} tabIndex={0}>
  <table>
   <thead><tr><th scope="col">{label}</th><th scope="col">수정 전</th><th scope="col">수정 후</th></tr></thead>
   <tbody>{changes.map(change=><tr key={change.key??change.label}>
    <th scope="row"><FinancialText value={change.label}/></th>
    <td><Amount value={change.before}/></td><td><Amount value={change.after}/></td>
   </tr>)}</tbody>
  </table>
 </div>;
}

function Adjustment({item}:{item:IncentiveHistoryRow['adjustments'][number]['after']}){
 if(!item)return <span>없음</span>;
 return <div>
  <span>{item.classification==='insurance-advance'?'4대보험 납부 전 반영':item.kind==='cost'?'추가 비용':'추가 매출'}</span>
  <strong><FinancialValue value={amount(item.amount)}/>원</strong>
  <p><FinancialValue value={item.note}/></p>
 </div>;
}

function RowChanges({row}:{row:IncentiveHistoryRow}){
 const rangeChanged=row.range.before&&row.range.after&&
  (row.range.before.from!==row.range.after.from||row.range.before.to!==row.range.after.to);
 const changes=[
  ...(row.baseRevenue?[{label:'기준 매출 · 부가세 제외',...row.baseRevenue}]:[]),
  ...(row.baseCost?[{label:'기준 비용',...row.baseCost}]:[]),
  ...(row.sourceRevenue?[{label:'매출 원본 입력액',...row.sourceRevenue}]:[]),
 ];
 return <section className="incentive-history-row">
  <h4><DateRange range={row.range.after??row.range.before}/> <span>{changeLabels[row.change]}</span></h4>
  {rangeChanged&&<p className="incentive-history-meta">이전 귀속 기간 <DateRange range={row.range.before}/></p>}
  {changes.length>0&&<MoneyChanges label="기준 금액" changes={changes}/>}
  {row.adjustments.length>0&&<ul className="incentive-history-changes">
   {row.adjustments.map((item,index)=><li key={`${item.before?.id??item.after?.id}:${index}`}>
    <h5>{changeLabels[item.change]}</h5>
    <div className="incentive-history-pair">
     <div><small>수정 전</small><Adjustment item={item.before}/></div>
     <div><small>수정 후</small><Adjustment item={item.after}/></div>
    </div>
   </li>)}
  </ul>}
  {row.evidence.length>0&&<dl className="incentive-history-changes">
   {row.evidence.map(item=><div key={item.field}>
    <dt>{evidenceLabels[item.field]}</dt>
    <dd className="incentive-history-pair">
     <div><small>수정 전</small><FinancialValue value={item.before||'—'}/></div>
     <div><small>수정 후</small><FinancialValue value={item.after||'—'}/></div>
    </dd>
   </div>)}
  </dl>}
 </section>;
}

function changedAmount(revision:IncentiveHistoryRevision){
 const {before,after}=revision;
 return before.teamPoolAmount!==after.teamPoolAmount||before.totalAllocation!==after.totalAllocation||revision.rows.some(row=>
  row.baseRevenue||row.baseCost||row.sourceRevenue||row.adjustments.some(item=>
   item.before?.amount!==item.after?.amount||item.before?.kind!==item.after?.kind));
}

export function IncentiveHistoryEntry({revision,open}:{revision:IncentiveHistoryRevision;open?:boolean}){
 const {before,after}=revision;
 const beforePeople=new Map(before.people.map(person=>[person.id,person]));
 const afterPeople=new Map(after.people.map(person=>[person.id,person]));
 const people=new Map([...beforePeople,...afterPeople]);
 const assigned=after.people.some(person=>person.totalAmount!==undefined);
 const payout=(person:typeof after.people[number]|undefined)=>person?.totalAmount??person?.personalAmount??null;
 const payoutChanges=Array.from(people,([id,person])=>({key:id,label:person.label,
  before:payout(beforePeople.get(id)),after:payout(afterPeople.get(id))}));
 payoutChanges.push(
  {key:'teamPoolAmount',label:assigned?'팀 재원 (개인별 금액에 포함)':'팀 전체 재원',before:before.teamPoolAmount,after:after.teamPoolAmount},
  {key:'totalAllocation',label:assigned?'지급 예상액 합계':'개인·팀 합계',before:before.totalAllocation,after:after.totalAllocation},
 );
 return <details className="incentive-history-entry" open={open}>
  <summary>
   <ChevronRight size={14} aria-hidden="true"/>
   <span><SavedTime value={revision.savedAt}/> <small>버전 {revision.version} · 변경 {revision.rows.length}건</small></span>
   {changedAmount(revision)?<span className="incentive-history-total"><span className="sr-only">인센티브 합계 수정 전 </span><Amount value={before.totalAllocation}/>
    <span aria-hidden="true"> → </span><span className="sr-only">수정 후 </span><Amount value={after.totalAllocation}/>
   </span>:<small className="incentive-history-total">금액 동일</small>}
  </summary>
  <div className="incentive-history-changes">
   <MoneyChanges label="정산 기간 실적" changes={[
    {label:'매출 총액',before:before.revenue,after:after.revenue},
    {label:'인정 비용',before:before.eligibleCosts,after:after.eligibleCosts},
    {label:'차감 후 이익',before:before.profit,after:after.profit},
   ]}/>
   <MoneyChanges label="정산 기간 예상 인센티브" changes={payoutChanges}/>
   {revision.rows.map(row=><RowChanges key={row.id} row={row}/>)}
   {revision.rows.length===0&&<p className="incentive-history-meta">세부 변경 내역이 없습니다.</p>}
  </div>
 </details>;
}

export function IncentiveHistoryList({history}:{history:IncentiveHistoryResponse}){
 if(history.revisions.length===0)return <p className="incentive-history-meta" role="status">저장된 변경 이력이 없습니다.</p>;
 const firstAmountChange=history.revisions.find(changedAmount)?.version;
 return <>
  <p className="incentive-history-meta">최근 저장 <SavedTime value={history.revisions[0].savedAt}/></p>
  <div className="incentive-history-list">{history.revisions.map(revision=><IncentiveHistoryEntry key={revision.version} revision={revision} open={revision.version===firstAmountChange||undefined}/>)}</div>
 </>;
}

function IncentiveHistoryContent({periodId,version,onAccessDenied}:HistoryQuery){
 const [history,setHistory]=useState<IncentiveHistoryResponse|null>(null);
 const [loading,setLoading]=useState(true);
 const [failure,setFailure]=useState<{message:string;beforeVersion?:number}|null>(null);
 const active=useRef<AbortController|null>(null);
 const load=useCallback(async(beforeVersion?:number)=>{
  if(active.current)return;
  const controller=new AbortController();
  active.current=controller;
  setLoading(true);setFailure(null);
  try{
   const params=new URLSearchParams({periodId,limit:'10'});
   if(beforeVersion!==undefined)params.set('beforeVersion',String(beforeVersion));
   const response=await fetch(`/api/incentive-settlement/history?${params}`,{cache:'no-store',signal:controller.signal});
   if(controller.signal.aborted)return;
   if(response.status===401||response.status===403){
    if(response.status===401)window.dispatchEvent(new Event('finance-auth-invalid'));
    onAccessDenied?.(response.status);
    throw Error('변경 이력을 조회할 수 있는 계정을 확인해주세요.');
   }
   if(response.status===404||response.status===501)throw Error('변경 이력 조회가 아직 연결되지 않았습니다.');
   if(!response.ok)throw Error('변경 이력을 불러오지 못했습니다.');
   const result=await response.json().catch(()=>null) as IncentiveHistoryResponse|null;
   if(controller.signal.aborted)return;
   if(!result||result.period?.id!==periodId||!Array.isArray(result.revisions))throw Error('저장된 변경 이력의 응답을 확인할 수 없습니다.');
   if(result.version!==version)throw Error('새 정산 자료가 저장되었습니다. 창을 닫고 자료를 다시 조회해주세요.');
   setHistory(previous=>beforeVersion!==undefined&&previous?{...result,revisions:[...previous.revisions,...result.revisions]}:result);
  }catch(error){
   if(!controller.signal.aborted)setFailure({message:error instanceof Error?error.message:'변경 이력을 불러오지 못했습니다.',beforeVersion});
  }finally{
   if(active.current===controller){active.current=null;if(!controller.signal.aborted)setLoading(false);}
  }
 },[periodId,version,onAccessDenied]);
 useEffect(()=>{
  const start=new AbortController();
  void Promise.resolve().then(()=>{if(!start.signal.aborted)return load();});
  return()=>{start.abort();active.current?.abort();active.current=null;};
 },[load]);
 return <div className="incentive-breakdown-body" role="region" aria-label="정산 변경 이력 목록" tabIndex={0}>
  <p className="incentive-history-meta">금액 단위 원 · 인센티브는 현재 계약 기준으로 다시 산출했습니다.</p>
  {history&&<IncentiveHistoryList history={history}/>}
  {loading&&<p className="incentive-history-meta" role="status">변경 이력을 불러오는 중…</p>}
  {failure&&<div><p className="incentive-error" role="alert">{failure.message}</p><Button type="button" variant="outline" size="sm" onClick={()=>void load(failure.beforeVersion)}>다시 시도</Button></div>}
  {history?.nextBeforeVersion!=null&&!failure&&!loading&&<div><Button type="button" variant="outline" size="sm" onClick={()=>void load(history.nextBeforeVersion??undefined)}>이전 이력 더 보기</Button></div>}
 </div>;
}

export function IncentiveRevisionHistory({disabled,...query}:HistoryQuery&{disabled?:boolean}){
 const [open,setOpen]=useState(false);
 return <Dialog open={open} onOpenChange={setOpen}>
  <DialogTrigger asChild><Button type="button" variant="outline" size="sm" disabled={disabled}><History size={15} aria-hidden="true"/>변경 이력</Button></DialogTrigger>
  <DialogContent className="incentive-breakdown-dialog incentive-history-dialog">
   <DialogHeader className="incentive-breakdown-header"><DialogTitle>정산 변경 이력</DialogTitle><DialogDescription>선택한 정산 기간의 최근 저장 내역입니다.</DialogDescription></DialogHeader>
   {open&&<IncentiveHistoryContent key={`${query.periodId}:${query.version}`} {...query}/>}
  </DialogContent>
 </Dialog>;
}
