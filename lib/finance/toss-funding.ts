import type {TossSettlementGroup,TossSettlementResponse} from '../toss/types';
import {isTossBankReceipt} from '../toss/reconcile';
import type {AccountFundingIncome} from './account-funding';
import {cashPlanInternalOrLoan} from './cash-estimates';
import type {Category,Dataset,Transaction} from './types';
import {isValidDateRange,parseFinanceDate,type DateRange} from './date-range';
import {calendarMonthRange,shiftCalendarMonth} from './transaction-calendar';
import type {CashPlan} from './cash-plan';

type MonthlyBankSales={
 nonToss:number|null;
 tossPayout:number|null;
 through:string|null;
 status:'ready'|'future'|'unavailable'|'review';
};

export type TossMonthlySale={
 month:string;
 through:string|null;
 amount:number|null;
 status:'ready'|'archived'|'unlinked'|'loading'|'error'|'unsynced'|'future'|'unavailable'|'review';
 bank?:MonthlyBankSales;
};

/** Sales are informational. Start at the first of each selected month, even
 * for mid-month plans. Payouts and bank matches never enter these totals. */
export function tossMonthlySales(businessIds:readonly string[],response:TossSettlementResponse|null,range:DateRange,asOf:string,failed=false){
 const result=new Map<string,TossMonthlySale[]>();
 if(!isValidDateRange(range)||!parseFinanceDate(asOf))return result;
 const syncedAt=Date.parse(response?.lastSyncedAt??'');
 const syncedDay=Number.isFinite(syncedAt)?new Date(syncedAt+9*3600000).toISOString().slice(0,10):null;
 const cutoff=[range.to,asOf,syncedDay??asOf].sort()[0];
 const merchants=new Map(response?.merchants.map(m=>[m.merchantId,m]));
 const linked=new Set(response?.merchants.map(m=>m.businessId));
 const firstMonth=range.from.slice(0,7),lastMonth=range.to.slice(0,7);
 const months:string[]=[];
 for(let month=firstMonth;;month=shiftCalendarMonth(month,1)){
  months.push(month);
  if(month===lastMonth)break;
 }
 type Total={amount:number;latest:string;review:boolean};
 const totals=new Map<string,Map<string,Total>>(businessIds.map(id=>[id,new Map()]));
 const seen=new Set<string>();
 for(const row of response?.settlements??[]){
  const business=totals.get(row.business_id),merchant=merchants.get(row.merchant_id);
  if(!business||merchant?.businessId!==row.business_id||merchant.accountId!==row.account_id)continue;
  if(row.sold_date<firstMonth+'-01'||row.sold_date>cutoff)continue;
  const key=JSON.stringify([row.merchant_id,row.transaction_key]);
  if(seen.has(key))continue;
  seen.add(key);
  const month=row.sold_date.slice(0,7);
  const total=business.get(month)??{amount:0,latest:'',review:false};
  total.amount+=row.amount; // Signed approval or cancellation, before fees.
  if(!Number.isSafeInteger(total.amount)||(row.amount>0&&row.pay_out_amount<0))total.review=true;
  if(row.sold_date>total.latest)total.latest=row.sold_date;
  business.set(month,total);
 }
 for(const [id,byMonth] of totals){
  result.set(id,months.map((month):TossMonthlySale=>{
   const missing=(status:TossMonthlySale['status']):TossMonthlySale=>({month,status,amount:null,through:null});
   if(!response)return missing(failed?'error':'loading');
   if(!response.configured||!linked.has(id))return missing('unlinked');
   const {from,to}=calendarMonthRange(month);
   if(from>asOf)return missing('future');
   if(!syncedDay||from>syncedDay)return missing(failed?'error':'unsynced');
   const total=byMonth.get(month);
   if(total?.review)return missing('review');
   // The last refresh window is payout-based. Older saved rows can still
   // exist, but an empty archive does not establish zero sales.
   const end=to<cutoff?to:cutoff;
   const covered=response.range&&response.range.from<=from&&response.range.to>=end;
   if(!total&&!covered)return missing('unavailable');
   const through=end===syncedDay&&total?total.latest:end;
   return {month,through,amount:total?.amount??0,status:covered&&!failed?'ready':'archived'};
  }));
 }
 return result;
}

// Bank descriptors can be full-width, punctuated or joined with a middle dot.
// Only use the bank's fields, never a free-text memo or a suggested category.
const receiptKey=(value:string)=>value.normalize('NFKC').replace(/[\s._()-]/g,'').toUpperCase();
const appPayers=new Set(['KRGOOGLE','APPLEINC','DBSLAASF']);
function priorMonthDateLabel(label:string,month:string){
 const match=/^(\d{4})(\d{2})(\d{2})$/.exec(label);
 if(!match)return false;
 const date=`${match[1]}-${match[2]}-${match[3]}`;
 return date.slice(0,7)<month&&!!parseFinanceDate(date);
}
function receiptChannel(row:Transaction,category:Category|undefined,matched:boolean){
 if(row.is_internal||cashPlanInternalOrLoan(row,category))return;
 const details=row.source_details;
 const labels=[row.description,details?.basic,details?.detail,details?.counterparty,details?.record]
  .flatMap(text=>text?text.split('·').map(receiptKey):[]).filter(Boolean);
 const name=receiptKey(category?.name??'');
 if([name,...labels].some(value=>/환급|캐시백|포인트|환불|체크(?:카드)?입금|카드취소|CASHBACK/.test(value)))return;
 // Some legacy statement imports truncate the payer to ten characters.
 // This is only a display exclusion; it cannot reconcile a projected payout.
 if(matched||isTossBankReceipt(row)||labels.some(value=>/^TOSSPAYMEN(T)?$/.test(value)))return 'tossPayout';
 if(labels.some(value=>appPayers.has(value))&&(!name||['매출','입금','현금입금','미매핑','미분류','지급수수료'].includes(name)))return 'nonToss';
 if(name!=='매출')return;
 // A bare prior-month date with no identifiable payer is not evidence of
 // a sale in this month. Preserve its saved category and leave it out here.
 if(labels.length&&labels.every(value=>priorMonthDateLabel(value,row.txn_date.slice(0,7))))return;
 return 'nonToss';
}

/** The bank ledger and Toss have independent cutoffs. Group receipts only for
 * display, without creating transactions or changing the balance forecast. */
export function cashPlanMonthlySales(data:Dataset,response:TossSettlementResponse|null,groups:readonly TossSettlementGroup[],range:DateRange,asOf:string,failed=false){
 const sales=tossMonthlySales(data.businesses.map(b=>b.id),response,range,asOf,failed);
 if(!sales.size)return sales;
 const from=range.from.slice(0,7)+'-01',end=range.to<asOf?range.to:asOf;
 const owners=new Map(data.accounts.map(account=>[account.id,account.business_id]));
 const categories=new Map(data.categories.map(category=>[category.id,category]));
 const internal=new Set(data.links.map(link=>link.in_transaction_id));
 const matched=new Set(groups.flatMap(group=>group.matchedTransactionIds));
 type BankTotal={nonToss:number;tossPayout:number;review:boolean};
 const totals=new Map<string,BankTotal>();
 const seen=new Map<string,{total:BankTotal;account:string;date:string;amount:number;channel:string|undefined}>();
 for(const row of data.transactions){
  if(row.txn_date<from||row.txn_date>end||!parseFinanceDate(row.txn_date)||owners.get(row.account_id)!==row.business_id||!sales.has(row.business_id))continue;
  const key=row.business_id+':'+row.txn_date.slice(0,7);
  let total=totals.get(key);
  if(!total){total={nonToss:0,tossPayout:0,review:false};totals.set(key,total);}
  if(row.direction!=='in'||internal.has(row.id))continue;
  const channel=receiptChannel(row,categories.get(row.category_id??''),matched.has(row.id));
  const previous=seen.get(row.id);
  if(previous){
   if(previous.account!==row.account_id||previous.date!==row.txn_date||previous.amount!==row.amount||previous.channel!==channel){
    previous.total.review=true;
    total.review=true;
   }
   continue;
  }
  seen.set(row.id,{total,account:row.account_id,date:row.txn_date,amount:row.amount,channel});
  if(!channel)continue;
  if(!row.id||!Number.isSafeInteger(row.amount)||row.amount<=0||!Number.isSafeInteger(total[channel]+row.amount)){total.review=true;continue;}
  total[channel]+=row.amount;
 }
 for(const [id,months] of sales){
  for(const row of months){
   const total=totals.get(id+':'+row.month),{from:start,to}=calendarMonthRange(row.month);
   row.bank=total&&!total.review
    ?{nonToss:total.nonToss,tossPayout:total.tossPayout,through:to<end?to:end,status:'ready'}
    :{nonToss:null,tossPayout:null,through:null,status:start>asOf?'future':total?'review':'unavailable'};
  }
 }
 return sales;
}

/** Only future, unreconciled provider receipts can change the cash projection. */
export function tossFundingIncome(groups:TossSettlementGroup[],range:DateRange,asOf:string):AccountFundingIncome[]{
 const unique=new Map<string,AccountFundingIncome>();
 for(const item of groups){
  if(item.status!=='pending'||!Number.isSafeInteger(item.pendingAmount)||item.pendingAmount<=0||!parseFinanceDate(item.date)||item.date<=asOf||item.date<range.from||item.date>range.to)continue;
  unique.set(item.id,{key:item.id,businessId:item.businessId,accountId:item.accountId,date:item.date,title:'토스 정산 입금',amount:item.pendingAmount});
 }
 return [...unique.values()];
}

export type TossCalendarIncome={
 key:string;
 businessId:string;
 accountId:string;
 date:string;
 title:string;
 /** Original signed provider net amount, not another bank deposit. */
 amount:number;
 status:TossSettlementGroup['status']|'zero'|'adjustment';
 label:string;
 receivedAmount:number;
 pendingAmount:number;
 /** A comparison only; a positive difference is not confirmed unpaid income. */
 differenceAmount:number;
 reason:string|null;
 merchantIds:string[];
 matchedTransactionIds:string[];
 /** Every calendar row is display-only, including a future expected receipt. */
 noCash:true;
};

const calendarStatuses=new Set<TossSettlementGroup['status']>(['pending','received','confirmation-needed','overdue']);
const calendarFingerprint=(item:TossSettlementGroup)=>JSON.stringify([item.businessId,item.accountId,item.date,item.amount,item.receivedAmount,item.pendingAmount,item.status,item.reason,[...item.merchantIds].sort(),[...item.matchedTransactionIds].sort()]);

/** Keep the provider date visible across today and receipt confirmation. Cash
 * projections must continue using tossFundingIncome, never these display rows.
 * Account/business eligibility is established by reconcileTossSettlements. */
export function tossCalendarIncome(groups:readonly TossSettlementGroup[],range:DateRange,asOf?:string):TossCalendarIncome[]{
 if(!isValidDateRange(range)||(asOf!==undefined&&!parseFinanceDate(asOf)))return [];
 type Entry={source:TossSettlementGroup;fingerprint:string;conflict:boolean};
 const byId=new Map<string,Entry>(),byScope=new Map<string,Entry>();
 for(const item of groups){
  if(!item.id.trim()||!item.businessId.trim()||!item.accountId.trim()||!parseFinanceDate(item.date)||!calendarStatuses.has(item.status)||!Number.isSafeInteger(item.amount)||!Number.isSafeInteger(item.receivedAmount)||item.receivedAmount<0||!Number.isSafeInteger(item.pendingAmount)||item.pendingAmount<0||!Number.isSafeInteger(item.amount-item.receivedAmount))continue;
  const scope=JSON.stringify([item.businessId,item.accountId,item.date]),fingerprint=calendarFingerprint(item);
  const idEntry=byId.get(item.id),scopeEntry=byScope.get(scope),previous=idEntry??scopeEntry;
  if(previous){
   if(idEntry&&scopeEntry&&idEntry!==scopeEntry){
    previous.conflict=true;
    for(const [key,entry] of byId)if(entry===scopeEntry)byId.set(key,previous);
    for(const [key,entry] of byScope)if(entry===scopeEntry)byScope.set(key,previous);
   }
   if(previous.fingerprint!==fingerprint)previous.conflict=true;
   byId.set(item.id,previous);byScope.set(scope,previous);
  }else{
   const entry={source:item,fingerprint,conflict:false};
   byId.set(item.id,entry);byScope.set(scope,entry);
  }
 }
 const result:TossCalendarIncome[]=[];
 for(const {source:item,conflict} of new Set(byId.values())){
  if(item.date<range.from||item.date>range.to)continue;
  let status:TossCalendarIncome['status']=item.status,label:string;
  let reason=item.reason;
  if(conflict){
   status='confirmation-needed';label='정산 자료 확인 필요';
   reason=[reason,'같은 정산 묶음의 자료가 달라 한 번만 표시합니다. 원본을 확인해주세요.'].filter(Boolean).join(' ');
  }else if(item.amount===0){status='zero';label='정산액 0';}
  else if(item.amount<0){status='adjustment';label='정산 차감액 확인';}
  else if(item.receivedAmount>0&&item.receivedAmount!==item.amount){status='confirmation-needed';label=item.receivedAmount<item.amount?'부분 입금 · 차액 확인':'입금 차액 확인';}
  else if(item.status==='received'&&item.receivedAmount===item.amount){status='received';label='입금 완료';}
  else if(item.status==='pending'&&item.receivedAmount===0&&item.pendingAmount===item.amount&&(!asOf||item.date>asOf)){status='pending';label='입금 예정';}
  else if(item.status==='overdue'||(asOf&&item.date<asOf)){status='overdue';label='지급일 경과 · 입금 확인 필요';}
  else{status='confirmation-needed';label=asOf&&item.date===asOf?'오늘 입금 확인 필요':'입금 확인 필요';}
  result.push({key:item.id,businessId:item.businessId,accountId:item.accountId,date:item.date,title:'토스 정산',amount:item.amount,status,label,receivedAmount:item.receivedAmount,pendingAmount:status==='pending'?item.pendingAmount:0,differenceAmount:item.amount-item.receivedAmount,reason,merchantIds:[...item.merchantIds],matchedTransactionIds:[...item.matchedTransactionIds],noCash:true});
 }
 return result.sort((a,b)=>a.date.localeCompare(b.date)||a.businessId.localeCompare(b.businessId)||a.accountId.localeCompare(b.accountId)||a.key.localeCompare(b.key));
}

/** The provider scenario never combines possibly duplicate manual income. */
export function tossCashForecastPlan(plan:CashPlan,incoming:AccountFundingIncome[]):CashPlan{
 return {...plan,businesses:plan.businesses.map(item=>{
  const scheduledIncome=incoming.filter(receipt=>receipt.businessId===item.business.id).map(receipt=>({date:receipt.date,title:receipt.title,amount:receipt.amount,direction:'in' as const,frequency:'once' as const,recurringId:`toss:${receipt.key}`,businessId:receipt.businessId,accountId:receipt.accountId}));
  const income=scheduledIncome.reduce((sum,receipt)=>sum+receipt.amount,0);
  return {...item,scheduledIncome,income,projected:item.afterExpenses===null?null:item.afterExpenses+income};
 })};
}
