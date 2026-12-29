"use client";

import {ChevronRight} from 'lucide-react';
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger} from '@/components/ui/dialog';
import {insuranceAdvanceMonth} from '@/lib/finance/incentive-bank-review';
import {calculateIncentiveRevenueAttribution,type IncentiveAdjustment,type IncentiveBreakdownLine,type IncentiveExactAmount,type IncentiveSettlementResult} from '@/lib/finance/incentive-settlement';
import {FinancialValue} from './financial-visibility';

type Month = IncentiveSettlementResult['rows'][number];
type DetailKind = 'revenue' | 'cost';
type AllocationMonth = IncentiveSettlementResult['monthlyAllocations'][number];
type DisplayAmount = number | bigint | IncentiveExactAmount;
const names = {revenue:'매출', cost:'비용'};
const wholeRevenue=(value:IncentiveExactAmount|null)=>value?BigInt(value.numerator)/BigInt(value.denominator):BigInt(0);

export function formatIncentiveAmount(value:DisplayAmount|null|undefined){
 if(value===null||value===undefined)return '자료 없음';
 const whole=typeof value==='number'?Math.trunc(value):typeof value==='bigint'?value:wholeRevenue(value);
 return Object.is(whole,-0)?'0':whole.toLocaleString('ko-KR');
}

function Money({value,excluded=false}:{value:DisplayAmount;excluded?:boolean}){
 const Amount = excluded?'del':'strong';
 return <Amount className="incentive-breakdown-money"><FinancialValue value={formatIncentiveAmount(value)}/>원</Amount>;
}

function Fact({label,value}:{label:string;value:DisplayAmount}){
 return <div><dt>{label}</dt><dd><Money value={value}/></dd></div>;
}

function SourceLines({lines,excluded=false}:{lines:IncentiveBreakdownLine[];excluded?:boolean}){
 return <ul className="incentive-breakdown-lines">
  {lines.map((line,index)=><li key={index}>
   <div>
    <span><FinancialValue value={line.label}/></span>
    <small><FinancialValue value={line.source}/></small>
   </div>
   <Money value={line.amount} excluded={excluded}/>
  </li>)}
 </ul>;
}

type CostLine=IncentiveBreakdownLine & {insuranceAdvance?:true};

function CostGroups({lines}:{lines:CostLine[]}){
 const groups = new Map<string,{lines:CostLine[];total:bigint;advance:bigint}>();
 for(const line of lines){
  const group = groups.get(line.group);
  const value=BigInt(line.amount),advance=line.insuranceAdvance?value:BigInt(0);
  if(group){group.lines.push(line);group.total+=value;group.advance+=advance;}
  else groups.set(line.group,{lines:[line],total:value,advance});
 }
 return <div className="incentive-breakdown-groups">
  {Array.from(groups,([label,group])=><details key={label}>
   <summary>
    <ChevronRight size={15} aria-hidden="true"/>
    <span><FinancialValue value={label}/> <small>{group.lines.length}건</small>
     {group.advance>BigInt(0)&&<small> · 납부 전 반영{group.advance!==group.total&&<> <FinancialValue value={formatIncentiveAmount(group.advance)}/>원</>}</small>}
    </span>
    <Money value={group.total}/>
   </summary>
   <SourceLines lines={group.lines}/>
  </details>)}
 </div>;
}

const isInsuranceAdvance=(item:IncentiveAdjustment)=>item.kind==='cost'&&!!insuranceAdvanceMonth(item.id);
function insuranceAdvanceLine(item:IncentiveAdjustment):CostLine|undefined{
 return isInsuranceAdvance(item)?{group:'4대보험',label:'납부 전 반영',amount:item.amount,source:item.note,insuranceAdvance:true}:undefined;
}
const adjustmentSource=(item:IncentiveAdjustment)=>item.id.startsWith('clobe-bank:')?'은행 거래 반영':'직접 추가';

function AdjustmentLines({items}:{items:IncentiveAdjustment[]}){
 return <ul className="incentive-breakdown-lines">
  {items.map((item,index)=><li key={`${item.id}:${index}`}>
   <div><span><FinancialValue value={item.note}/></span><small>{adjustmentSource(item)}</small></div>
   <Money value={item.amount}/>
  </li>)}
 </ul>;
}

function ExcludedCosts({lines}:{lines:IncentiveBreakdownLine[]}){
 return <section className="incentive-breakdown-section incentive-breakdown-excluded" aria-label="인센티브 비용 제외">
  <div className="incentive-breakdown-section-heading"><h3>인센티브 비용 제외</h3></div>
  <SourceLines lines={lines} excluded/>
 </section>;
}

export function IncentiveMonthBreakdown({row,kind}:{row:Month;kind:DetailKind}){
 const revenue = kind==='revenue';
 const label = names[kind];
 const total = revenue?row.revenue:row.eligibleCosts;
 const base = revenue?row.baseRevenue:row.baseEligibleCosts;
 const lines = row.breakdown?.[kind]??[];
 // A net-only source can have fractional won and no whole-won detail lines.
 // Check the expected base through the same attribution path as the monthly table.
 const baseChannel=revenue&&!lines.length&&row.breakdown?.revenueBaseChannel
  ?calculateIncentiveRevenueAttribution([{...row,adjustments:[]}]) : null;
 const excludedCosts = revenue?[]:row.breakdown?.excludedCosts??[];
 const advanceLines = revenue?[]:row.adjustments.flatMap(item=>insuranceAdvanceLine(item)??[]);
 const adjustments = row.adjustments.filter(item=>item.kind===kind&&!isInsuranceAdvance(item));
 const adjustmentTotal = adjustments.reduce((sum,item)=>sum+item.amount,0);
 const difference = revenue?row.revenueBreakdownDifference:row.costBreakdownDifference;
 const hasDifference = typeof difference==='number'?difference!==0:!!difference&&difference.numerator!=='0';
 return <div className="incentive-breakdown-body" role="region" aria-label={`${label} 상세 내역`} tabIndex={0}>
  <div className="incentive-breakdown-total">
   <span>{label} 총액{revenue&&<small>부가세 제외</small>}</span>
   <Money value={total}/>
  </div>
  <section className="incentive-breakdown-section" aria-label={`기준 ${label}`}>
   <div className="incentive-breakdown-section-heading"><h3>기준 {label}</h3><Money value={base}/></div>
   {lines.length>0?<>
    {revenue?<SourceLines lines={lines}/>:<CostGroups lines={lines}/>}
    <dl className="incentive-breakdown-facts">
     {hasDifference&&difference!==null&&difference!==undefined&&<Fact label="기준액 차이" value={difference}/>}
     {revenue&&row.vatDeduction&&<>
      <Fact label="부가세 포함 원본" value={row.sourceRevenue}/>
      <Fact label="분리한 부가세" value={row.vatDeduction}/>
     </>}
    </dl>
   </>:baseChannel&&!baseChannel.unclassified?(
    <dl className="incentive-breakdown-facts">
     <Fact label={row.breakdown?.revenueBaseChannel?.channel==='toss'?'토스 매출':'토스 외 매출'} value={base}/>
    </dl>
   ):<p className="incentive-breakdown-empty">기준 {label}의 세부 자료가 등록되지 않았습니다.</p>}
  </section>
  {advanceLines.length>0&&<section className="incentive-breakdown-section" aria-label="4대보험 납부 전 반영">
   <CostGroups lines={advanceLines}/>
  </section>}
  {adjustments.length>0&&<section className="incentive-breakdown-section" aria-label={`추가 ${label}`}>
   <div className="incentive-breakdown-section-heading"><h3>추가 {label}</h3><Money value={adjustmentTotal}/></div>
   <AdjustmentLines items={adjustments}/>
  </section>}
  {excludedCosts.length>0&&<ExcludedCosts lines={excludedCosts}/>}
 </div>;
}

export function IncentiveMonthlyCostBreakdown({total,rows}:{total:number;rows:Month[]}){
 const lines:CostLine[]=[],excludedCosts:IncentiveBreakdownLine[]=[],adjustments:IncentiveAdjustment[]=[];
 const reconciliation:{id:string;label:string;amount:number}[]=[];
 for(const row of rows){
  lines.push(...(row.breakdown?.cost??[]));
  excludedCosts.push(...(row.breakdown?.excludedCosts??[]));
  const residual=row.costBreakdownDifference??row.baseEligibleCosts;
  if(residual!==0){
   const label=row.costBreakdownDifference===null?'세부 미등록 기준 비용':'기준액 차이';
   reconciliation.push({id:row.id,label:rows.length>1?`${label} · ${row.from} ~ ${row.to}`:label,amount:residual});
  }
  const classifications=new Map(row.breakdown?.costAdjustmentGroups?.map(item=>[item.id,item]));
  for(const adjustment of row.adjustments){
   if(adjustment.kind!=='cost')continue;
   const advance=insuranceAdvanceLine(adjustment);
   if(advance){lines.push(advance);continue;}
   const group=classifications.get(adjustment.id);
   if(group){
    const source=adjustmentSource(adjustment);
    lines.push({group:group.group,label:group.label,amount:adjustment.amount,
     source:adjustment.note===group.label?source:`${source} · ${adjustment.note}`});
   }else adjustments.push(adjustment);
  }
 }
 return <div className="incentive-breakdown-body" role="region" aria-label="월별 인정 비용 상세 내역" tabIndex={0}>
  <div className="incentive-breakdown-total"><span>인정 비용 총액</span><Money value={total}/></div>
  {(lines.length>0||reconciliation.length>0)&&<section className="incentive-breakdown-section" aria-label="항목별 인정 비용">
   <div className="incentive-breakdown-section-heading"><h3>항목별 인정 비용</h3></div>
   {lines.length>0&&<CostGroups lines={lines}/>}
   {reconciliation.length>0&&<dl className="incentive-breakdown-facts">
    {reconciliation.map(item=><Fact key={item.id} label={item.label} value={item.amount}/>)}
   </dl>}
  </section>}
  {lines.length===0&&reconciliation.length===0&&adjustments.length===0&&<p className="incentive-breakdown-empty">등록된 인정 비용 항목이 없습니다.</p>}
  {adjustments.length>0&&<section className="incentive-breakdown-section" aria-label="추가 비용">
   <div className="incentive-breakdown-section-heading"><h3>추가 비용</h3><Money value={adjustments.reduce((sum,item)=>sum+item.amount,0)}/></div>
   <AdjustmentLines items={adjustments}/>
  </section>}
  {excludedCosts.length>0&&<ExcludedCosts lines={excludedCosts}/>}
 </div>;
}

export function IncentiveMonthlyRevenueBreakdown({total,rows}:{total:IncentiveExactAmount;rows:Month[]}){
 const {toss,nonToss,unclassified}=calculateIncentiveRevenueAttribution(rows);
 const wholeDifference=wholeRevenue(total)-wholeRevenue(toss)-wholeRevenue(nonToss)-wholeRevenue(unclassified);
 const channels=[{label:'토스 매출',value:toss},{label:'토스 외 매출',value:nonToss}];
 return <div className="incentive-breakdown-body" role="region" aria-label="월별 매출 상세 내역" tabIndex={0}>
  <div className="incentive-breakdown-total"><span>매출 총액<small>부가세 제외</small></span><Money value={total}/></div>
  <dl className="incentive-breakdown-facts incentive-source-split">
   {channels.map(({label,value})=>value?<Fact key={label} label={label} value={value}/>:<div key={label}>
    <dt>{label}</dt><dd>미확인</dd>
   </div>)}
   {unclassified&&<Fact label="채널 미확인" value={unclassified}/>}
   {wholeDifference!==BigInt(0)&&<Fact label="원 미만 표시 차이" value={wholeDifference}/>}
  </dl>
 </div>;
}

export function MonthlyIncentiveBreakdownAmount({month,rows,kind}:{month:AllocationMonth;rows:Month[];kind:DetailKind}){
 const label=kind==='revenue'?'매출':'인정 비용';
 const total=kind==='revenue'?month.revenue:month.eligibleCosts;
 const monthLabel=`${month.month.slice(0,4)}년 ${Number(month.month.slice(5))}월`;
 const start=rows[0]?.from??`${month.month}-01`;
 return <Dialog>
  <DialogTrigger asChild>
   <button type="button" className="incentive-breakdown-trigger incentive-monthly-breakdown-trigger">
    <span className="sr-only">{monthLabel} {label} </span>
    <FinancialValue value={formatIncentiveAmount(total)}/>
    <span className="sr-only"> 내역 보기</span><ChevronRight size={13} aria-hidden="true"/>
   </button>
  </DialogTrigger>
  <DialogContent className="incentive-breakdown-dialog">
   <DialogHeader className="incentive-breakdown-header">
    <DialogTitle>{monthLabel} {label} 구성</DialogTitle>
    <DialogDescription><time dateTime={start}>{start}</time> ~ <time dateTime={month.through}>{month.through}</time></DialogDescription>
   </DialogHeader>
   {kind==='revenue'?<IncentiveMonthlyRevenueBreakdown total={month.revenue} rows={rows}/>
    :<IncentiveMonthlyCostBreakdown total={month.eligibleCosts} rows={rows}/>}
  </DialogContent>
 </Dialog>;
}

export function MonthlyIncentiveAmount({row,kind}:{row:Month;kind:DetailKind}){
 const label = names[kind];
 const total = kind==='revenue'?row.revenue:row.eligibleCosts;
 const sameMonth = row.from.slice(0,7)===row.to.slice(0,7);
 const monthLabel = sameMonth?`${row.from.slice(0,4)}년 ${Number(row.from.slice(5,7))}월 `:'';
 return <div className="incentive-monthly-amount">
  <div className="incentive-monthly-total">
   <span className="incentive-mobile-label">{label} 총액</span>
   <strong><FinancialValue value={formatIncentiveAmount(total)}/></strong>
  </div>
  <Dialog>
   <DialogTrigger asChild>
    <button type="button" className="incentive-breakdown-trigger" aria-label={`${row.from} ~ ${row.to} ${label} 내역 보기`}>
     {label} 내역 보기 <ChevronRight size={13} aria-hidden="true"/>
    </button>
   </DialogTrigger>
   <DialogContent className="incentive-breakdown-dialog">
    <DialogHeader className="incentive-breakdown-header">
     <DialogTitle>{monthLabel}{label} 구성</DialogTitle>
     <DialogDescription><time dateTime={row.from}>{row.from}</time> ~ <time dateTime={row.to}>{row.to}</time></DialogDescription>
    </DialogHeader>
    <IncentiveMonthBreakdown row={row} kind={kind}/>
   </DialogContent>
  </Dialog>
 </div>;
}
