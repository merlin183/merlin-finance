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
};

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
