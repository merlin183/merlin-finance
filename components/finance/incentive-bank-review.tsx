"use client";

import {useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {ChevronLeft,ChevronRight,RefreshCw,Search} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {applyIncentiveBankReview,findIncentiveBankAdjustment,recognizedInsuranceAdvanceMonths,type IncentiveBankEdit,type IncentiveBankEvidence,type IncentiveBankRow,type IncentiveBankSnapshot} from '@/lib/finance/incentive-bank-review';
import type {IncentivePeriod,IncentiveRow} from '@/lib/finance/incentive-settlement';
import {Panel} from './common';
import {FinancialInput,FinancialText,FinancialTextarea,FinancialValue,useFinancialVisibility} from './financial-visibility';

const pageSize=20;
const won=(amount:number)=>Math.trunc(amount).toLocaleString('ko-KR');
const directionLabel=(direction:IncentiveBankRow['direction'])=>direction==='in'?'입금':'출금';
const recognitionLabel=(kind:IncentiveBankEdit['kind'])=>kind==='revenue'?'매출':'비용';
const sourceAmount=(row:IncentiveBankRow)=>`${row.direction==='in'?'+':'−'}${won(row.amount)}원`;
type BankEditSession={row:IncentiveBankRow;period:IncentivePeriod;version:number;fetchedAt?:string};
type SaveBankAdjustment=(version:number,rows:IncentiveRow[],evidence?:IncentiveBankEvidence)=>Promise<void>;
type DirectionFilter='all'|'in'|'out';

function rowKey(row:IncentiveBankRow){return `${row.date}T${row.time}`;}

export function IncentiveBankTable({rows,period,onSelect}:{rows:IncentiveBankRow[];period:IncentivePeriod;onSelect:(row:IncentiveBankRow)=>void}){
 const {amountsVisible}=useFinancialVisibility();
 return <div className="incentive-table-scroll incentive-bank-table" tabIndex={0} role="region" aria-label="은행 입출금 거래 목록">
  <table>
   <thead><tr>
    <th scope="col">거래일시</th><th scope="col">계좌·거래 내역</th><th scope="col">구분</th><th scope="col">은행 원본 금액</th><th scope="col">정산 반영</th><th scope="col">검토</th>
   </tr></thead>
   <tbody>{rows.map(row=>{
    const selected=findIncentiveBankAdjustment(period,row.id)?.adjustment;
    const covered=row.direction==='out'?row.coveredInsuranceMonth:undefined;
    return <tr key={row.id}>
     <th scope="row"><time dateTime={rowKey(row)}>{row.date}</time><small>{row.time}</small></th>
     <td className="incentive-bank-description">
      <strong><FinancialValue value={row.description||'내용 없음'}/></strong>
      <small><FinancialValue value={[row.account,row.category].filter(Boolean).join(' · ')}/></small>
     </td>
     <td><span className="incentive-bank-direction" data-direction={row.direction}>{directionLabel(row.direction)}</span></td>
     <td><strong><FinancialValue value={sourceAmount(row)}/></strong></td>
     <td>{covered?<><span className="incentive-bank-selected">기반영</span><small>{covered} 귀속 4대보험</small>
      {selected&&<small>기존 반영 확인</small>}
     </>:selected?<><span className="incentive-bank-selected">{recognitionLabel(selected.kind)}</span><small><FinancialValue value={`${won(selected.amount)}원`}/></small></>:<span className="incentive-bank-unselected">미반영</span>}</td>
     <td><Button type="button" size="xs" variant="outline" disabled={!amountsVisible||!!covered&&!selected} onClick={()=>onSelect(row)}>{selected?'수정':'선택'}</Button></td>
    </tr>;
   })}</tbody>
  </table>
 </div>;
}

export function IncentiveBankEditor({editing,onClose,onSave}:{editing:BankEditSession;onClose:()=>void;onSave:SaveBankAdjustment}){
 const {amountsVisible}=useFinancialVisibility();
 const {row,period,version,fetchedAt}=editing;
 const selected=findIncentiveBankAdjustment(period,row.id)?.adjustment;
 const kind=selected?.kind??(row.direction==='in'?'revenue':'cost');
 const initialAmount=selected?String(selected.amount):kind==='cost'?String(Math.trunc(row.amount)):'';
 const [amount,setAmount]=useState(initialAmount),[note,setNote]=useState(selected?.note??row.description.slice(0,500));
 const [saving,setSaving]=useState(false),[error,setError]=useState('');
 const busy=useRef(false),alive=useRef(true);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const blocked=kind==='cost'&&!!row.coveredInsuranceMonth;
 const valid=!blocked&&/^[1-9]\d{0,12}$/.test(amount.trim())&&note.trim().length>0;
 async function save(remove:boolean){
  if(!amountsVisible||busy.current||(!remove&&!valid))return;
  busy.current=true;setSaving(true);setError('');
  try{
   const rows=applyIncentiveBankReview(period,row,remove?null:{kind,amount:Number(amount.trim()),note:note.trim()});
   const bankEvidence=!remove&&row.proof&&fetchedAt?{id:row.id,insuranceMonth:row.insuranceMonth,fetchedAt,signature:row.proof}:undefined;
   await onSave(version,rows,bankEvidence);
   if(alive.current)onClose();
  }catch(cause){
   if(alive.current)setError(cause instanceof Error?cause.message:'정산 반영을 저장하지 못했습니다.');
  }finally{
   busy.current=false;if(alive.current)setSaving(false);
  }
 }
 function submit(event:FormEvent){event.preventDefault();void save(false);}
 return <Dialog open onOpenChange={open=>{if(!open&&!busy.current)onClose();}}>
  <DialogContent className="incentive-editor" onEscapeKeyDown={event=>{if(saving)event.preventDefault();}} onInteractOutside={event=>{if(saving)event.preventDefault();}}>
   <DialogHeader>
    <DialogTitle>은행 거래 정산 편집</DialogTitle>
    <DialogDescription>입력한 금액은 기존 정산에 별도 항목으로 추가됩니다.</DialogDescription>
   </DialogHeader>
   <dl className="incentive-bank-original" aria-label="은행 원본 거래">
    <div><dt>은행 원본</dt><dd><FinancialValue value={sourceAmount(row)}/></dd></div>
    <div><dt><time dateTime={rowKey(row)}>{row.date} {row.time}</time></dt><dd><FinancialValue value={row.account}/></dd></div>
    <div><dt>{directionLabel(row.direction)} 내역</dt><dd><FinancialValue value={row.description||'내용 없음'}/></dd></div>
   </dl>
   {blocked&&<p className="incentive-editor-help" role="status">{row.coveredInsuranceMonth} 귀속 4대보험은 납부 전 반영했습니다.</p>}
   <form onSubmit={submit}>
    <fieldset disabled={saving||blocked}>
     <label>{kind==='revenue'?'인정 매출 · 부가세 제외':'인정 비용 · 원'}
      <FinancialInput inputMode="numeric" value={amount} onChange={event=>setAmount(event.target.value)}/>
     </label>
     <label>정산 메모
      <FinancialTextarea value={note} onChange={event=>setNote(event.target.value)} maxLength={500} rows={2}/>
     </label>
    </fieldset>
    {error&&<p role="alert" className="incentive-error"><FinancialText value={error}/></p>}
    {!amountsVisible&&<p className="incentive-editor-help">금액 표시를 켜면 수정·저장할 수 있습니다.</p>}
    <div className="incentive-editor-actions incentive-bank-editor-actions">
     {selected&&<Button type="button" variant="outline" className="incentive-bank-remove" disabled={saving||!amountsVisible} onClick={()=>void save(true)}>반영 제외</Button>}
     <Button type="button" variant="outline" disabled={saving} onClick={onClose}>닫기</Button>
     <Button type="submit" disabled={saving||!valid||!amountsVisible}>{saving?'저장 중…':'정산 반영'}</Button>
    </div>
   </form>
  </DialogContent>
 </Dialog>;
}

export function IncentiveBankReview({period,periods,version,onSave,onAccessDenied}:{period:IncentivePeriod;periods:readonly IncentivePeriod[];version:number;onSave:SaveBankAdjustment;onAccessDenied:(status:number)=>void}){
 const {amountsVisible}=useFinancialVisibility();
 const [snapshot,setSnapshot]=useState<IncentiveBankSnapshot|null>(null),[syncing,setSyncing]=useState(false),[error,setError]=useState('');
 const [editing,setEditing]=useState<BankEditSession|null>(null);
 const [direction,setDirection]=useState<DirectionFilter>('all'),[query,setQuery]=useState(''),[page,setPage]=useState(1);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 const activeQuery=amountsVisible?query.trim().normalize('NFKC').toLocaleLowerCase('ko-KR'):'';
 const coveredInsuranceMonths=useMemo(()=>recognizedInsuranceAdvanceMonths(periods),[periods]);
 const filtered=useMemo(()=>{
  const rows=snapshot?.rows??[];
  return rows.filter(row=>(direction==='all'||row.direction===direction)&&(!activeQuery||
   [row.date,row.account,row.description,row.category??''].some(text=>text.normalize('NFKC').toLocaleLowerCase('ko-KR').includes(activeQuery))))
   .map(row=>row.insuranceMonth?{...row,coveredInsuranceMonth:coveredInsuranceMonths.has(row.insuranceMonth)?row.insuranceMonth:undefined}:row);
 },[snapshot,direction,activeQuery,coveredInsuranceMonths]);
 const pageCount=Math.max(1,Math.ceil(filtered.length/pageSize)),currentPage=Math.min(page,pageCount);
 const visibleRows=filtered.slice((currentPage-1)*pageSize,currentPage*pageSize);
 const selectedCount=period.rows.reduce((count,row)=>count+(row.adjustments??[]).filter(item=>item.id.startsWith('clobe-bank:')).length,0);
 async function sync(){
  if(request.current)return;
  const controller=new AbortController();
  request.current=controller;setSyncing(true);setError('');
  try{
   const response=await fetch('/api/incentive-settlement/bank-transactions',{
    method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',
    body:JSON.stringify({periodId:period.id}),signal:controller.signal,
   });
   const result=await response.json().catch(()=>null) as (IncentiveBankSnapshot&{error?:string})|null;
   if(controller.signal.aborted)return;
   if(response.status===401||response.status===403){
    if(response.status===401)window.dispatchEvent(new Event('finance-auth-invalid'));
    setSnapshot(null);setEditing(null);onAccessDenied(response.status);return;
   }
   if(!response.ok)throw Error(result?.error||'Clobe 은행 거래를 조회하지 못했습니다.');
   if(!result||result.periodId!==period.id||!Array.isArray(result.rows)||!Array.isArray(result.warnings))throw Error('Clobe 은행 거래 범위를 확인할 수 없습니다.');
   setSnapshot({...result,rows:[...result.rows].sort((a,b)=>rowKey(b).localeCompare(rowKey(a))||a.id.localeCompare(b.id))});
   setPage(1);
  }catch(cause){
   if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'Clobe 은행 거래를 조회하지 못했습니다.');
  }finally{
   if(request.current===controller){request.current=null;if(!controller.signal.aborted)setSyncing(false);}
  }
 }
 return <Panel title="은행 입출금 검토" className="incentive-bank-panel" action={<Button type="button" size="sm" disabled={syncing} onClick={()=>void sync()}>
  <RefreshCw size={15} className={syncing?'animate-spin':undefined} aria-hidden="true"/>{syncing?'은행 거래 조회 중…':'Clobe 최신 동기화'}
 </Button>}>
  <div className="incentive-panel-body incentive-bank-review-body">
   <p className="incentive-intro">선택한 정산 기간의 입출금을 조회합니다. 직접 선택한 거래만 정산에 반영됩니다.</p>
   <p className="incentive-bank-metadata" role="status">{snapshot?<><time dateTime={snapshot.from}>{snapshot.from}</time> ~ <time dateTime={snapshot.to}>{snapshot.to}</time> · 조회 {snapshot.rows.length.toLocaleString('ko-KR')}건 · 정산 반영 {selectedCount.toLocaleString('ko-KR')}건</>:<>정산 반영 {selectedCount.toLocaleString('ko-KR')}건</>}</p>
   {error&&<p className="incentive-error" role="alert"><FinancialText value={error}/>{snapshot?' 마지막 조회 목록을 표시합니다.':''}</p>}
   {snapshot&&(!snapshot.complete||snapshot.warnings.length>0)&&<aside className="incentive-bank-warning" aria-label="은행 조회 상태">
    <strong>{snapshot.complete?'은행 조회 확인 사항':'일부 거래만 조회했습니다.'}</strong>
    {snapshot.warnings.length>0&&<ul>{snapshot.warnings.map((message,index)=><li key={index}><FinancialText value={message}/></li>)}</ul>}
   </aside>}
   {snapshot&&snapshot.rows.length>0?<div className="incentive-bank-results">
    <div className="incentive-bank-filters">
     <label className="incentive-bank-search"><Search size={15} aria-hidden="true"/>
      <FinancialInput aria-label="계좌·거래 내역 검색" value={query} placeholder="계좌·거래 내역 검색" onChange={event=>{setQuery(event.target.value);setPage(1);}}/>
     </label>
     <select aria-label="입출금 구분" value={direction} onChange={event=>{setDirection(event.target.value as DirectionFilter);setPage(1);}}>
      <option value="all">전체 입출금</option><option value="in">입금</option><option value="out">출금</option>
     </select>
    </div>
    {visibleRows.length>0?<IncentiveBankTable rows={visibleRows} period={period} onSelect={row=>setEditing({row,period,version,fetchedAt:snapshot.fetchedAt})}/>:<p className="incentive-bank-empty">검색 조건에 맞는 거래가 없습니다.</p>}
    {filtered.length>pageSize&&<nav aria-label="은행 거래 페이지" className="incentive-bank-pagination">
     <Button type="button" size="xs" variant="outline" aria-label="이전 페이지" disabled={currentPage===1} onClick={()=>setPage(currentPage-1)}><ChevronLeft size={14} aria-hidden="true"/></Button>
     <span>{currentPage} / {pageCount} 페이지</span>
     <Button type="button" size="xs" variant="outline" aria-label="다음 페이지" disabled={currentPage===pageCount} onClick={()=>setPage(currentPage+1)}><ChevronRight size={14} aria-hidden="true"/></Button>
    </nav>}
   </div>:snapshot?.complete?<p className="incentive-bank-empty">해당 기간에 조회된 거래가 없습니다.</p>:null}
  </div>
  {editing&&<IncentiveBankEditor editing={editing} onClose={()=>setEditing(null)} onSave={onSave}/>}
 </Panel>;
}
