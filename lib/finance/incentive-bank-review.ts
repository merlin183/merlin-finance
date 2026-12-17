import {parseFinanceDate} from './date-range';
import {addDays,today} from './format';
import {
 INCENTIVE_BANK_DRAFT_PREFIX,
 INCENTIVE_BANK_DRAFT_SOURCE,
 incentivePeriodSchema,
 incentiveRowSchema,
 isIncentiveBankDraft,
 type IncentiveAdjustment,
 type IncentivePeriod,
 type IncentiveRow,
} from './incentive-settlement';
import {calendarMonthRange} from './transaction-calendar';

export type IncentiveBankRow={
 id:string;
 date:string;
 time:string;
 account:string;
 description:string;
 direction:'in'|'out';
 amount:number;
 category:string|null;
 insuranceMonth?:string;
 coveredInsuranceMonth?:string;
 proof?:string;
};

export type IncentiveBankEvidence={id:string;insuranceMonth?:string;fetchedAt:string;signature:string};

export type IncentiveBankSnapshot={
 periodId:string;
 from:string;
 to:string;
 fetchedAt:string;
 rows:IncentiveBankRow[];
 complete:boolean;
 warnings:string[];
};

export type IncentiveBankEdit=Pick<IncentiveAdjustment,'kind'|'amount'|'note'>;

const bankIdPattern=/^clobe-bank:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[1-9]\d{0,15}$/;
const insuranceAdvancePrefix='insurance-advance:';
const monthPattern=/^\d{4}-(?:0[1-9]|1[0-2])$/;

export function insuranceAdvanceId(month:string){
 if(!monthPattern.test(month))throw Error('보험료 귀속월을 확인해주세요.');
 return insuranceAdvancePrefix+month;
}

export function insuranceAdvanceMonth(id:string):string|undefined{
 if(!id.startsWith(insuranceAdvancePrefix))return undefined;
 const month=id.slice(insuranceAdvancePrefix.length);
 return monthPattern.test(month)?month:undefined;
}

export function insuranceAdvanceRowMonth(row:Pick<IncentiveRow,'from'|'to'>):string|undefined{
 const month=row.from.slice(0,7);
 return parseFinanceDate(row.from)&&parseFinanceDate(row.to)&&row.from<=row.to&&row.to.startsWith(month+'-')
  ?month:undefined;
}

export function recognizedInsuranceAdvanceMonths(periods:readonly IncentivePeriod[]):Set<string>{
 const months=new Set<string>();
 for(const period of periods)for(const row of period.rows)for(const adjustment of row.adjustments??[]){
  if(!adjustment.id.startsWith(insuranceAdvancePrefix))continue;
  const month=insuranceAdvanceMonth(adjustment.id);
  if(!month||month!==insuranceAdvanceRowMonth(row)||adjustment.kind!=='cost'||!Number.isSafeInteger(adjustment.amount)||adjustment.amount<=0){
   throw Error('납부 전 4대보험 항목의 귀속월과 비용을 확인해주세요.');
  }
  if(months.has(month))throw Error('같은 귀속월의 납부 전 4대보험이 이미 반영되어 있습니다.');
  months.add(month);
 }
 return months;
}

export function validateIncentiveBankSave(
 periods:readonly IncentivePeriod[], targetPeriodId:string, rows:IncentiveRow[],
 evidence:IncentiveBankEvidence|undefined, verify:(evidence:IncentiveBankEvidence)=>boolean,
){
 const target=periods.find(period=>period.id===targetPeriodId);
 if(!target)throw Error('저장할 정산 기간을 확인해주세요.');
 const updatedPeriods=periods.map(period=>period===target?{...period,rows}:period);
 // A designation in either revision must protect the same save, including an
 // attempt to remove the designation while also adding a matching bank debit.
 const months=new Set([...recognizedInsuranceAdvanceMonths(periods),...recognizedInsuranceAdvanceMonths(updatedPeriods)]);
 const previousRows=new Map(target.rows.map(row=>[row.id,row.adjustments??[]]));
 const bankCounts=new Map<string,number>();
 for(const period of updatedPeriods)for(const row of period.rows)for(const adjustment of row.adjustments??[]){
  if(adjustment.id.startsWith('clobe-bank:')){
   bankCounts.set(adjustment.id,(bankCounts.get(adjustment.id)??0)+1);
  }
 }

 const addedBankIds:string[]=[];
 for(const row of rows){
  const previous=previousRows.get(row.id)??[];
  const current=row.adjustments??[];
  const previousIds=new Set(previous.map(item=>item.id));
  const currentIds=new Set(current.map(item=>item.id));
  for(const adjustment of current){
   if(previousIds.has(adjustment.id))continue;
   if(insuranceAdvanceMonth(adjustment.id)&&!previous.some(item=>item.kind==='cost'
    &&!item.id.startsWith('clobe-bank:')&&!item.id.startsWith(insuranceAdvancePrefix)
    &&item.amount===adjustment.amount&&item.note===adjustment.note&&!currentIds.has(item.id))){
    throw Error('납부 전 4대보험은 같은 행의 기존 수동 비용을 지정해주세요.');
   }
   if(!adjustment.id.startsWith('clobe-bank:'))continue;
   if(!bankIdPattern.test(adjustment.id))throw Error('은행 거래 식별자를 확인해주세요.');
   if((bankCounts.get(adjustment.id)??0)>1)throw Error('같은 은행 거래가 이미 정산 내역에 반영되어 있습니다.');
   addedBankIds.push(adjustment.id);
  }
 }
 if(addedBankIds.length===0||months.size===0)return;
 if(addedBankIds.length!==1||!evidence||evidence.id!==addedBankIds[0]||!verify(evidence)){
  throw Error('은행 거래를 다시 조회한 뒤 반영해주세요.');
 }
 if(evidence.insuranceMonth&&months.has(evidence.insuranceMonth)){
  throw Error('해당 귀속월의 4대보험이 이미 정산에 반영되어 있습니다.');
 }
}

export function findIncentiveBankAdjustment(period:IncentivePeriod,id:string){
 if(!bankIdPattern.test(id))return undefined;
 for(const row of period.rows){
  const adjustment=row.adjustments?.find(item=>item.id===id);
  if(adjustment)return {row,adjustment};
 }
 return undefined;
}

function newDraftRow(period:IncentivePeriod,date:string,asOf:string):IncentiveRow{
 const month=calendarMonthRange(date.slice(0,7));
 let from=month.from>period.from?month.from:period.from;
 let to=[month.to,period.to,asOf].sort()[0];
 for(const row of period.rows){
  if(row.to<date&&row.to>=from)from=addDays(row.to,1);
  if(row.from>date&&row.from<=to)to=addDays(row.from,-1);
 }
 const precedingDraft=period.rows.find(row=>isIncentiveBankDraft(row)
  &&row.from>=month.from&&addDays(row.to,1)===from);
 if(precedingDraft)return {...precedingDraft,to};
 return {
  id:`${INCENTIVE_BANK_DRAFT_PREFIX}${from}`,from,to,
  revenue:'0',eligibleCosts:0,status:'draft',source:INCENTIVE_BANK_DRAFT_SOURCE,
  note:'선택한 은행 거래만 반영했습니다. 월 기준 자료를 따로 입력하세요.',
 };
}

/** Read-only bank evidence supplies identity and date. Only this adjustment is
 * written to the settlement's existing revision-controlled rows. */
export function applyIncentiveBankReview(
 period:IncentivePeriod,bankRow:IncentiveBankRow,edit:IncentiveBankEdit|null,asOf=today(),
):IncentiveRow[]{
 if(!bankIdPattern.test(bankRow.id))throw Error('은행 거래 식별자를 확인해주세요.');
 const existing=findIncentiveBankAdjustment(period,bankRow.id);
 if(existing&&period.rows.some(row=>row.id!==existing.row.id&&row.adjustments?.some(item=>item.id===bankRow.id))){
  throw Error('같은 은행 거래가 정산 내역에 중복돼 있습니다.');
 }
 if(edit===null){
  if(!existing)return period.rows;
  return period.rows.map(row=>row.id===existing.row.id
   ?{...row,adjustments:row.adjustments?.filter(item=>item.id!==bankRow.id)}:row);
 }
 if(bankRow.coveredInsuranceMonth||(bankRow.insuranceMonth&&recognizedInsuranceAdvanceMonths([period]).has(bankRow.insuranceMonth))){
  throw Error('해당 귀속월의 4대보험이 이미 정산에 반영되어 있습니다.');
 }
 if(!parseFinanceDate(bankRow.date)||!parseFinanceDate(asOf)||bankRow.date<period.from||bankRow.date>period.to||bankRow.date>asOf){
  throw Error('정산 기간 안에서 조회한 은행 거래만 반영할 수 있습니다.');
 }
 if(existing&&(bankRow.date<existing.row.from||bankRow.date>existing.row.to)){
  throw Error('은행 거래일이 바뀌었습니다. 기존 반영을 취소한 뒤 다시 반영해주세요.');
 }
 const row=existing?.row??period.rows.find(candidate=>candidate.from<=bankRow.date&&bankRow.date<=candidate.to)
  ??newDraftRow(period,bankRow.date,asOf);
 const adjustment:IncentiveAdjustment={id:bankRow.id,kind:edit.kind,amount:edit.amount,note:edit.note.trim()};
 const others=row.adjustments??[];
 const adjustments=existing?others.map(item=>item.id===bankRow.id?adjustment:item):[...others,adjustment];
 const updated=incentiveRowSchema.safeParse({...row,adjustments});
 if(!updated.success){
  const full=updated.error.issues.some(issue=>issue.code==='too_big'&&issue.path.length===1&&issue.path[0]==='adjustments');
  throw Error(full?'이 기간에 저장할 수 있는 추가 내역 수를 초과했습니다.':'반영 금액과 메모를 확인해주세요.');
 }
 const rows=period.rows.some(candidate=>candidate.id===row.id)
  ?period.rows.map(candidate=>candidate.id===row.id?updated.data:candidate)
  :[...period.rows,updated.data];
 if(!incentivePeriodSchema.safeParse({...period,rows}).success)throw Error('반영 후 정산 기간과 합계를 확인해주세요.');
 return rows;
}
