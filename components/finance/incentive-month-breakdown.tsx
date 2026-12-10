"use client";

import {ChevronRight} from 'lucide-react';
import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger} from '@/components/ui/dialog';
import type {IncentiveBreakdownLine, IncentiveExactAmount, IncentiveSettlementResult} from '@/lib/finance/incentive-settlement';
import {FinancialValue} from './financial-visibility';

type Month = IncentiveSettlementResult['rows'][number];
type DetailKind = 'revenue' | 'cost';
type DisplayAmount = number | IncentiveExactAmount;
const names = {revenue:'매출', cost:'비용'};

export function formatIncentiveAmount(value:DisplayAmount|null|undefined){
 if(value===null||value===undefined)return '자료 없음';
 const whole=typeof value==='number'?Math.trunc(value):BigInt(value.numerator)/BigInt(value.denominator);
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

function CostGroups({lines}:{lines:IncentiveBreakdownLine[]}){
 const groups = new Map<string,{lines:IncentiveBreakdownLine[];total:number}>();
 for(const line of lines){
  const group = groups.get(line.group);
  if(group){group.lines.push(line);group.total+=line.amount;}
  else groups.set(line.group,{lines:[line],total:line.amount});
 }
 return <div className="incentive-breakdown-groups">
  {Array.from(groups,([label,group])=><details key={label}>
   <summary>
    <ChevronRight size={15} aria-hidden="true"/>
    <span><FinancialValue value={label}/> <small>{group.lines.length}건</small></span>
    <Money value={group.total}/>
   </summary>
   <SourceLines lines={group.lines}/>
  </details>)}
 </div>;
}

export function IncentiveMonthBreakdown({row,kind}:{row:Month;kind:DetailKind}){
 const revenue = kind==='revenue';
 const label = names[kind];
 const total = revenue?row.revenue:row.eligibleCosts;
 const base = revenue?row.baseRevenue:row.baseEligibleCosts;
 const lines = row.breakdown?.[kind]??[];
 const excludedCosts = revenue?[]:row.breakdown?.excludedCosts??[];
 const adjustments = row.adjustments.filter(item=>item.kind===kind);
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
   </>:<p className="incentive-breakdown-empty">기준 {label}의 세부 자료가 등록되지 않았습니다.</p>}
  </section>
  {adjustments.length>0&&<section className="incentive-breakdown-section" aria-label={`추가 ${label}`}>
   <div className="incentive-breakdown-section-heading"><h3>추가 {label}</h3><Money value={adjustmentTotal}/></div>
   <ul className="incentive-breakdown-lines">
    {adjustments.map(item=><li key={item.id}>
     <div><span><FinancialValue value={item.note}/></span><small>{item.id.startsWith('clobe-bank:')?'은행 거래 반영':'직접 추가'}</small></div>
     <Money value={item.amount}/>
    </li>)}
   </ul>
  </section>}
  {excludedCosts.length>0&&<section className="incentive-breakdown-section incentive-breakdown-excluded" aria-label="인센티브 비용 제외">
   <div className="incentive-breakdown-section-heading"><h3>인센티브 비용 제외</h3></div>
   <SourceLines lines={excludedCosts} excluded/>
  </section>}
 </div>;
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
