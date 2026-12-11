"use client";

import {useEffect,useId,useRef,useState} from 'react';
import {Download,FileText} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle,DialogTrigger} from '@/components/ui/dialog';
import {calculateIncentiveSettlement,type IncentivePeriod} from '@/lib/finance/incentive-settlement';
import type {IncentivePdfTarget} from '@/lib/finance/incentive-pdf-model';
import {useFinancialVisibility} from './financial-visibility';

function filenamePart(value:string){
 return value.replace(/[^\p{L}\p{N} _-]/gu,'').trim().slice(0,60);
}

function ReportExportForm({businessName,period}:{businessName:string;period:IncentivePeriod}){
 const selectId=useId();
 const [selection,setSelection]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [file,setFile]=useState<{url:string;name:string;audience:string}|null>(null);
 const currentRequest=useRef<AbortController|null>(null);
 useEffect(()=>()=>currentRequest.current?.abort(),[]);
 useEffect(()=>()=>{if(file)URL.revokeObjectURL(file.url);},[file]);

 async function createReport(){
  if(!selection||currentRequest.current)return;
  const target:IncentivePdfTarget=selection==='admin'
   ?{mode:'admin'}
   :{mode:'individual',personId:selection.slice('person:'.length)};
  const controller=new AbortController();
  currentRequest.current=controller;
  setBusy(true);
  setError('');
  setFile(null);
  try{
   const [{buildIncentivePdfReport},{renderIncentivePdf}]=await Promise.all([
    import('@/lib/finance/incentive-pdf-model'),import('@/lib/finance/incentive-pdf-document'),
   ]);
   if(controller.signal.aborted)return;
   const result=calculateIncentiveSettlement(period);
   const report=buildIncentivePdfReport({businessName,result,basisBps:period.basisBps,teamBps:period.teamBps,target});
   const blob=await renderIncentivePdf(report);
   if(controller.signal.aborted)return;
   const audience=report.mode==='admin'?'관리자용':report.person.label;
   const name=[filenamePart(businessName),'인센티브_정산',filenamePart(audience)||'대상자용',period.from,period.to].filter(Boolean).join('_');
   setFile({url:URL.createObjectURL(blob),name:`${name}.pdf`,audience});
  }catch{
   if(!controller.signal.aborted)setError('PDF를 만들지 못했습니다. 다시 시도해 주세요.');
  }finally{
   currentRequest.current=null;
   if(!controller.signal.aborted)setBusy(false);
  }
 }

 return <>
  <div className="incentive-pdf-controls">
   <label htmlFor={selectId}>보고서 종류</label>
   <select id={selectId} value={selection} disabled={busy} onChange={event=>{setSelection(event.target.value);setFile(null);setError('');}}>
    <option value="">보고서를 선택하세요</option>
    <option value="admin">관리자용 · 정산 전체</option>
    <optgroup label="대상자용 · 본인 정산">
     {period.people.map(person=><option key={person.id} value={`person:${person.id}`}>{person.label}</option>)}
    </optgroup>
   </select>
   <Button type="button" size="sm" variant="outline" disabled={!selection||busy} onClick={()=>void createReport()}>
    <FileText size={15} aria-hidden="true"/>{busy?'PDF 만드는 중…':'PDF 미리보기'}
   </Button>
   {file&&<Button asChild size="sm"><a href={file.url} download={file.name}><Download size={15} aria-hidden="true"/>PDF 저장</a></Button>}
  </div>
  {error&&<p className="incentive-error" role="alert">{error}</p>}
  {file&&<iframe className="incentive-pdf-preview" title={`${file.audience} 인센티브 정산 PDF`} src={file.url}/>}
 </>;
}

export function IncentivePdfExport({businessName,period,disabled}:{businessName:string;period:IncentivePeriod;disabled:boolean}){
 const {amountsVisible}=useFinancialVisibility();
 if(disabled||!amountsVisible)return <Button type="button" size="sm" variant="outline" disabled><Download size={15} aria-hidden="true"/>PDF 다운로드</Button>;
 return <Dialog>
  <DialogTrigger asChild><Button type="button" size="sm" variant="outline"><Download size={15} aria-hidden="true"/>PDF 다운로드</Button></DialogTrigger>
  <DialogContent className="incentive-pdf-dialog">
   <DialogHeader>
    <DialogTitle>인센티브 정산 PDF</DialogTitle>
    <DialogDescription>관리자용에는 전체 정산을, 대상자용에는 선택한 사람의 정산만 담습니다.</DialogDescription>
   </DialogHeader>
   <ReportExportForm businessName={businessName} period={period}/>
  </DialogContent>
 </Dialog>;
}
