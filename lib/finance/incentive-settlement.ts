import {z} from 'zod';
import {parseFinanceDate,type DateRange} from './date-range';

type Fraction={numerator:bigint;denominator:bigint};
/** JSON-safe exact value. decimal is a rounded display only, never a new basis. */
export type IncentiveExactAmount={numerator:string;denominator:string;decimal:string};
const ZERO=BigInt(0),ONE=BigInt(1),TWO=BigInt(2),TEN=BigInt(10);
const BPS=BigInt(10000);
const MAX_MONEY=BigInt(Number.MAX_SAFE_INTEGER);
const DAY_MS=86400000;
const decimalPattern=/^-?(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/;
const abs=(value:bigint)=>value<ZERO?-value:value;
function gcd(left:bigint,right:bigint):bigint{
 left=abs(left);right=abs(right);
 while(right){const remainder=left%right;left=right;right=remainder;}
 return left;
}
function fraction(numerator:bigint,denominator=ONE):Fraction{
 if(denominator<=ZERO)throw new RangeError('계산 기준의 분모를 확인해주세요.');
 const divisor=gcd(numerator,denominator);
 return {numerator:numerator/divisor,denominator:denominator/divisor};
}
function add(left:Fraction,right:Fraction):Fraction{
 return fraction(left.numerator*right.denominator+right.numerator*left.denominator,left.denominator*right.denominator);
}
const multiply=(value:Fraction,numerator:bigint,denominator=ONE)=>fraction(value.numerator*numerator,value.denominator*denominator);
function decimalFraction(value:string):Fraction{
 const negative=value.startsWith('-');
 const [whole,places='']=value.replace(/^[+-]/,'').split('.');
 return fraction(BigInt(whole+places)*(negative?-ONE:ONE),TEN**BigInt(places.length));
}
const validDecimal=(value:string)=>decimalPattern.test(value)&&abs(decimalFraction(value).numerator)<=MAX_MONEY*decimalFraction(value).denominator;
/** Only non-negative distribution amounts reach won rounding. */
const roundHalfUp=(value:Fraction)=>(value.numerator*TWO+value.denominator)/(value.denominator*TWO);
function exactAmount(value:Fraction):IncentiveExactAmount{
 const scale=BigInt(1000000);
 const magnitude=roundHalfUp(fraction(abs(value.numerator)*scale,value.denominator));
 const whole=magnitude/scale;
 const places=String(magnitude%scale).padStart(6,'0').replace(/0+$/,'');
 return {
  numerator:String(value.numerator),denominator:String(value.denominator),
  decimal:`${value.numerator<ZERO&&magnitude!==ZERO?'-':''}${whole}${places?'.'+places:''}`,
 };
}
function checkedMoney(value:bigint):number{
 if(value<ZERO||value>MAX_MONEY)throw new RangeError('합계가 원 단위 정수로 표시할 수 있는 범위를 벗어났습니다.');
 return Number(value);
}
const dateSchema=z.string().refine(value=>!!parseFinanceDate(value),'유효한 YYYY-MM-DD 날짜를 입력해주세요.');
const identitySchema=z.string().trim().min(1).max(80);
const bpsSchema=z.number().int().min(0).max(10000);
const moneySchema=z.number().int().min(0).max(9999999999999);
const revenueSchema=z.string().max(32).refine(validDecimal,'매출은 처리 가능한 범위의 소수점 6자리 이내 숫자 문자열이어야 합니다.');
const adjustmentSchema=z.object({
 id:identitySchema,
 kind:z.enum(['revenue','cost']),
 amount:moneySchema.min(1),
 note:z.string().trim().min(1).max(500),
}).strict();
export type IncentiveAdjustment=z.infer<typeof adjustmentSchema>;

const breakdownLineSchema=z.object({
 group:z.string().trim().min(1).max(80),
 label:z.string().trim().min(1).max(200),
 amount:z.number().int().min(-9999999999999).max(9999999999999).refine(value=>value!==0),
 source:z.string().trim().min(1).max(120),
}).strict();
const revenueChannelSchema=z.enum(['toss','non-toss']);
type RevenueChannel=z.infer<typeof revenueChannelSchema>;
export const incentiveBreakdownSchema=z.object({
 revenue:z.array(breakdownLineSchema.extend({channel:revenueChannelSchema.optional()})).max(120),
 cost:z.array(breakdownLineSchema).max(120),
 // Display evidence for payments excluded from the settlement calculation.
 excludedCosts:z.array(breakdownLineSchema).max(120).optional(),
 // Classify an existing adjustment for display. Its amount still comes from the saved row.
 costAdjustmentGroups:z.array(z.object({
  id:identitySchema,
  group:z.string().trim().min(1).max(80),
  label:z.string().trim().min(1).max(200),
 }).strict()).max(50).refine(groups=>new Set(groups.map(group=>group.id)).size===groups.length).optional(),
 revenueAdjustmentChannels:z.array(z.object({id:identitySchema,channel:revenueChannelSchema}).strict())
  .max(50).refine(items=>new Set(items.map(item=>item.id)).size===items.length).optional(),
 revenueBaseChannel:z.object({channel:revenueChannelSchema,expectedSourceRevenue:revenueSchema}).strict().optional(),
}).strict();
export type IncentiveBreakdownLine=z.infer<typeof breakdownLineSchema>;
export type IncentiveBreakdown=z.infer<typeof incentiveBreakdownSchema>;

/** A supplied zero is a real source value; an absent interval is missing data. */
export const incentiveRowSchema=z.object({
 id:identitySchema,
 from:dateSchema,
 to:dateSchema,
 revenue:revenueSchema,
 eligibleCosts:moneySchema,
 status:z.enum(['draft','reviewed']),
 source:z.string().trim().min(1).max(500),
 note:z.string().max(2000),
 // When provided, revenue holds the original gross amount. Its exact net
 // fraction is gross*10000/(10000+vatBps), without a rounded intermediate.
 revenueBasis:z.object({kind:z.literal('gross-vat-inclusive'),vatBps:bpsSchema}).strict().optional(),
 adjustments:z.array(adjustmentSchema).max(50).optional(),
 breakdown:incentiveBreakdownSchema.optional(),
}).strict().superRefine((row,context)=>{
 if(parseFinanceDate(row.from)&&parseFinanceDate(row.to)&&row.from>row.to){
  context.addIssue({code:z.ZodIssueCode.custom,path:['to'],message:'종료일은 시작일 이후여야 합니다.'});
 }
 const ids=new Set<string>();
 for(const [index,adjustment] of (row.adjustments??[]).entries()){
  if(ids.has(adjustment.id)){
   context.addIssue({code:z.ZodIssueCode.custom,path:['adjustments',index,'id'],message:'중복된 추가 내역 식별자입니다.'});
  }
  ids.add(adjustment.id);
 }
});
export type IncentiveRow=z.infer<typeof incentiveRowSchema>;

const periodFields=z.object({
 id:identitySchema,
 label:z.string().trim().min(1).max(200),
 from:dateSchema,
 to:dateSchema,
 paymentDueDate:dateSchema,
 basisBps:bpsSchema,
 teamBps:bpsSchema,
 people:z.array(z.object({
  id:identitySchema,label:z.string().trim().min(1).max(100),personalBps:bpsSchema,
  // Share of the distribution base already reserved in teamBps. Zero is an explicit assignment.
  teamShareBps:bpsSchema.optional(),
  monthlySalary:moneySchema.optional(),
 }).strict()).min(1).max(100),
 rows:z.array(incentiveRowSchema).max(366),
}).strict();
export type IncentivePeriod=z.infer<typeof periodFields>;
export const INCENTIVE_BANK_DRAFT_PREFIX='bank-draft:';
export const INCENTIVE_BANK_DRAFT_SOURCE='Clobe 은행 거래 검토';

function sourceRevenueAfterVat(original:Fraction,basis:IncentiveRow['revenueBasis']){
 return basis?multiply(original,BPS,BPS+BigInt(basis.vatBps)):original;
}

function rowAmounts(row:IncentiveRow){
 const originalRevenue=decimalFraction(row.revenue);
 const netRevenue=sourceRevenueAfterVat(originalRevenue,row.revenueBasis);
 let addedRevenue=ZERO,costs=BigInt(row.eligibleCosts);
 for(const adjustment of row.adjustments??[]){
  if(adjustment.kind==='revenue')addedRevenue+=BigInt(adjustment.amount);
  else costs+=BigInt(adjustment.amount);
 }
 return {revenue:add(netRevenue,fraction(addedRevenue)),baseRevenue:netRevenue,originalRevenue,costs};
}
/** Apportion the existing whole-won pool. Stable IDs break equal remainders
 * so reordering the same people cannot move a won between recipients. */
function splitTeamPool(pool:bigint,period:IncentivePeriod):bigint[]|null{
 if(period.people[0]?.teamShareBps===undefined)return null;
 if(!period.teamBps||pool===ZERO)return period.people.map(()=>ZERO);
 const divisor=BigInt(period.teamBps);
 const shares=period.people.map(({id,teamShareBps},index)=>{
  const weighted=pool*BigInt(teamShareBps??0);
  return {id,index,whole:weighted/divisor,remainder:weighted%divisor};
 });
 const amounts=shares.map(share=>share.whole);
 const extra=pool-amounts.reduce((sum,amount)=>sum+amount,ZERO);
 shares.sort((a,b)=>Number(b.remainder-a.remainder)||(a.id<b.id?-1:a.id>b.id?1:0));
 for(let i=0;i<Number(extra);i++)amounts[shares[i].index]+=ONE;
 return amounts;
}
function distribution(profit:Fraction,period:IncentivePeriod){
 const distributableBase=profit.numerator>ZERO?multiply(profit,BigInt(period.basisBps),BPS):fraction(ZERO);
 const personal=period.people.map(person=>roundHalfUp(multiply(distributableBase,BigInt(person.personalBps),BPS)));
 const personalTotal=personal.reduce((sum,value)=>sum+value,ZERO);
 const teamPool=roundHalfUp(multiply(distributableBase,BigInt(period.teamBps),BPS));
 const team=splitTeamPool(teamPool,period);
 const payouts=personal.map((amount,index)=>amount+(team?.[index]??ZERO));
 return {distributableBase,personal,personalTotal,teamPool,team,payouts,totalAllocation:personalTotal+teamPool};
}
function financials(period:IncentivePeriod){
 let revenue=fraction(ZERO),costs=ZERO;
 for(const row of period.rows){
  const amounts=rowAmounts(row);
  revenue=add(revenue,amounts.revenue);
  costs+=amounts.costs;
 }
 const profit=add(revenue,fraction(-costs));
 return {revenue,costs,profit,...distribution(profit,period)};
}

/** Runtime configuration only: no employee names, rates, periods or salaries
 * are supplied by the application as implicit contract defaults. */
export const incentivePeriodSchema=periodFields.superRefine((period,context)=>{
 const issue=(path:(string|number)[],message:string)=>context.addIssue({code:z.ZodIssueCode.custom,path,message});
 if(parseFinanceDate(period.from)&&parseFinanceDate(period.to)&&period.from>period.to)issue(['to'],'정산 종료일은 시작일 이후여야 합니다.');
 if(parseFinanceDate(period.paymentDueDate)&&parseFinanceDate(period.to)&&period.paymentDueDate<period.to)issue(['paymentDueDate'],'지급 예정일은 정산 종료일 이전일 수 없습니다.');
 const people=new Set<string>();
 let allocatedBps=period.teamBps;
 for(const [index,person] of period.people.entries()){
  if(people.has(person.id))issue(['people',index,'id'],'중복된 대상자 식별자입니다.');
  people.add(person.id);allocatedBps+=person.personalBps;
 }
 if(allocatedBps>10000)issue(['people'],'개인 비율과 팀 전체 비율의 합은 100% 이하여야 합니다.');
 const assigned=period.people.some(person=>person.teamShareBps!==undefined);
 if(assigned){
  if(period.people.some(person=>person.teamShareBps===undefined)){
   issue(['people'],'팀 배분율은 0%인 대상자를 포함해 전원 입력해주세요.');
   return;
  }
  if(period.people.reduce((sum,person)=>sum+(person.teamShareBps??0),0)!==period.teamBps){
   issue(['people'],'대상자별 팀 배분율의 합은 팀 전체 비율과 일치해야 합니다.');
   return;
  }
 }
 const ids=new Set<string>();
 const ordered=period.rows.map((row,index)=>({row,index})).sort((left,right)=>left.row.from.localeCompare(right.row.from)||left.row.to.localeCompare(right.row.to));
 let previousTo='';
 for(const {row,index} of ordered){
  if(ids.has(row.id))issue(['rows',index,'id'],'중복된 자료 식별자입니다.');
  ids.add(row.id);
  if(row.from<period.from||row.to>period.to)issue(['rows',index,'from'],'자료의 기간이 정산 기간을 벗어났습니다.');
  if(previousTo&&row.from<=previousTo)issue(['rows',index,'from'],'정산 자료의 기간이 중복됩니다.');
  if(row.to>previousTo)previousTo=row.to;
 }
 // refinements can run after another non-fatal validation issue. Do not attempt
 // BigInt arithmetic on fractional, invalid or malformed values in that case.
 const arithmeticValid=Number.isSafeInteger(period.basisBps)&&Number.isSafeInteger(period.teamBps)
  &&period.people.every(person=>Number.isSafeInteger(person.personalBps)
   &&(person.teamShareBps===undefined||Number.isSafeInteger(person.teamShareBps)&&person.teamShareBps>=0))
  &&period.rows.every(row=>validDecimal(row.revenue)&&Number.isSafeInteger(row.eligibleCosts)
   &&(row.adjustments??[]).every(adjustment=>Number.isSafeInteger(adjustment.amount))
   &&(!row.revenueBasis||Number.isSafeInteger(row.revenueBasis.vatBps)&&row.revenueBasis.vatBps>=0));
 if(arithmeticValid){
  const totals=financials(period);
  if(abs(totals.revenue.numerator)>MAX_MONEY*totals.revenue.denominator)issue(['rows'],'매출 합계가 처리 가능한 범위를 벗어났습니다.');
  if(totals.costs>MAX_MONEY)issue(['rows'],'비용 합계가 처리 가능한 범위를 벗어났습니다.');
  if(totals.totalAllocation>MAX_MONEY)issue(['people'],'배분 합계가 처리 가능한 범위를 벗어났습니다.');
 }
});

const dayNumber=(date:string)=>Date.parse(`${date}T00:00:00Z`)/DAY_MS;
const dateFromDay=(day:number)=>new Date(day*DAY_MS).toISOString().slice(0,10);
export function isIncentiveBankDraft(row:IncentiveRow){
 return row.id.startsWith(INCENTIVE_BANK_DRAFT_PREFIX)&&row.source===INCENTIVE_BANK_DRAFT_SOURCE
  &&row.status==='draft'&&Number(row.revenue)===0&&row.eligibleCosts===0&&!row.revenueBasis;
}
type MonthlyAllocationAmount={change:string;cumulative:string};
type MonthlyAllocation={
 month:string;through:string;includesEarlierMonth:boolean;
 rowIds:string[];
 revenue:IncentiveExactAmount;eligibleCosts:number;profit:IncentiveExactAmount;
 personal:MonthlyAllocationAmount[];team:MonthlyAllocationAmount;total:MonthlyAllocationAmount;
};

function monthlyAllocations(period:IncentivePeriod,orderedRows:IncentiveRow[]):MonthlyAllocation[]{
 const byMonth=new Map<string,{through:string;rowIds:string[];revenue:Fraction;costs:bigint;includesEarlierMonth:boolean}>();
 for(const row of orderedRows){
  if(isIncentiveBankDraft(row)&&!row.adjustments?.length)continue;
  // A row spanning multiple months contains a single total. Keep it together in its closing month.
  const month=row.to.slice(0,7),prior=byMonth.get(month);
  const {revenue,costs}=rowAmounts(row);
  const rowIds=prior?.rowIds??[];
  rowIds.push(row.id);
  byMonth.set(month,{through:row.to,rowIds,revenue:prior?add(prior.revenue,revenue):revenue,costs:(prior?.costs??ZERO)+costs,
   includesEarlierMonth:!!prior?.includesEarlierMonth||row.from.slice(0,7)!==month});
 }
 let profit=fraction(ZERO),previous=distribution(profit,period);
 const amounts=(current:bigint,prior:bigint)=>({change:String(current-prior),cumulative:String(current)});
 return Array.from(byMonth,([month,entry])=>{
  const monthProfit=add(entry.revenue,fraction(-entry.costs));
  profit=add(profit,monthProfit);
  const current=distribution(profit,period);
  const personal=current.payouts.map((value,index)=>amounts(value,previous.payouts[index]));
  const team=amounts(current.teamPool,previous.teamPool),total=amounts(current.totalAllocation,previous.totalAllocation);
  previous=current;
  return {month,through:entry.through,rowIds:entry.rowIds,includesEarlierMonth:entry.includesEarlierMonth,
   revenue:exactAmount(entry.revenue),eligibleCosts:checkedMoney(entry.costs),profit:exactAmount(monthProfit),personal,team,total};
 });
}

function sourceCoverage(period:IncentivePeriod){
 const activity=period.rows.filter(row=>!isIncentiveBankDraft(row)||!!row.adjustments?.length);
 const ordered=period.rows.filter(row=>!isIncentiveBankDraft(row)).sort((left,right)=>left.from.localeCompare(right.from));
 const from=dayNumber(period.from),to=dayNumber(period.to);
 const missingRanges:DateRange[]=[];
 let cursor=from,coveredDays=0;
 for(const row of ordered){
  const start=dayNumber(row.from),end=dayNumber(row.to);
  if(cursor<start)missingRanges.push({from:dateFromDay(cursor),to:dateFromDay(start-1)});
  cursor=end+1;coveredDays+=end-start+1;
 }
 if(cursor<=to)missingRanges.push({from:dateFromDay(cursor),to:period.to});
 const continuousThrough=(reviewedOnly:boolean)=>{
  let cursor=from;
  for(const row of ordered){
   if(dayNumber(row.from)!==cursor||reviewedOnly&&row.status!=='reviewed')break;
   cursor=dayNumber(row.to)+1;
  }
  return cursor===from?null:dateFromDay(cursor-1);
 };
 return {
  hasData:activity.length>0,complete:missingRanges.length===0,
  through:continuousThrough(false),reviewedThrough:continuousThrough(true),
  latestSourceDate:ordered.at(-1)?.to??null,missingRanges,
  draftRowIds:activity.filter(row=>row.status==='draft').map(row=>row.id),
  coveredDays,totalDays:to-from+1,
 };
}
export type IncentiveSettlementResult={
 period:Pick<IncentivePeriod,'id'|'label'|'from'|'to'|'paymentDueDate'>;
 coverage:ReturnType<typeof sourceCoverage>;
 totals:{revenue:IncentiveExactAmount|null;eligibleCosts:number|null;profit:IncentiveExactAmount|null;
  distributableBase:IncentiveExactAmount|null;personalTotal:number|null;teamPoolAmount:number|null;totalAllocation:number|null};
 people:(IncentivePeriod['people'][number]&{personalAmount:number|null;teamAmount:number|null;totalAmount:number|null})[];
 monthlyAllocations:MonthlyAllocation[];
 rows:{id:string;from:string;to:string;revenue:IncentiveExactAmount;eligibleCosts:number;
  baseRevenue:IncentiveExactAmount;baseEligibleCosts:number;profit:IncentiveExactAmount;
  breakdown?:IncentiveBreakdown;sourceRevenue:IncentiveExactAmount;vatDeduction:IncentiveExactAmount|null;
  revenueBreakdownDifference:IncentiveExactAmount|null;costBreakdownDifference:number|null;
  revenueBasis?:IncentiveRow['revenueBasis'];
  status:IncentiveRow['status'];source:string;note:string;adjustments:IncentiveAdjustment[]}[];
};

// Older manual app settlements recorded their channel as a separate memo field.
// Use the label only for display. The saved adjustment already carries the net amount.
function appSettlementChannel(adjustment:IncentiveAdjustment):RevenueChannel|undefined{
 if(adjustment.id.startsWith('clobe-bank:'))return;
 const [title,detail,channel]=adjustment.note.split('·',3).map(field=>field.trim());
 if(/^(?:[1-9]|1[0-2])월 앱 정산 [1-9]\d*건$/.test(title)&&detail&&/^토스 외 매출(?:\.|$)/.test(channel??'')){
  return 'non-toss';
 }
}

/** Evidence accounts for the saved net revenue. Unmatched balances can be signed. */
export function calculateIncentiveRevenueAttribution(rows:IncentiveSettlementResult['rows']){
 const zero=fraction(ZERO);
 const channels:Record<RevenueChannel,Fraction|null>={toss:null,'non-toss':null};
 let unclassified=zero,hasUnclassified=false;
 const addChannel=(channel:RevenueChannel,value:Fraction)=>{
  channels[channel]=add(channels[channel]??zero,value);
 };
 for(const row of rows){
  let classifiedBase=zero;
  const lines=row.breakdown?.revenue??[];
  for(const line of lines){
   if(!line.channel){hasUnclassified=true;continue;}
   const value=sourceRevenueAfterVat(fraction(BigInt(line.amount)),row.revenueBasis);
   addChannel(line.channel,value);
   classifiedBase=add(classifiedBase,value);
  }
  const base=fraction(BigInt(row.baseRevenue.numerator),BigInt(row.baseRevenue.denominator));
  const mappedBase=row.breakdown?.revenueBaseChannel;
  if(!lines.length&&mappedBase){
   const expected=decimalFraction(mappedBase.expectedSourceRevenue);
   if(String(expected.numerator)===row.sourceRevenue.numerator&&String(expected.denominator)===row.sourceRevenue.denominator){
    addChannel(mappedBase.channel,base);
    classifiedBase=base;
   }
  }
  const residual=add(base,multiply(classifiedBase,-ONE));
  unclassified=add(unclassified,residual);
  if(residual.numerator!==ZERO)hasUnclassified=true;

  const classifiedAdjustments=new Map(row.breakdown?.revenueAdjustmentChannels?.map(item=>[item.id,item.channel]));
  for(const adjustment of row.adjustments){
   if(adjustment.kind!=='revenue')continue;
   const channel=classifiedAdjustments.get(adjustment.id)??appSettlementChannel(adjustment);
   const value=fraction(BigInt(adjustment.amount));
   if(channel)addChannel(channel,value);
   else{unclassified=add(unclassified,value);hasUnclassified=true;}
  }
 }
 const channelAmount=(value:Fraction|null)=>value?exactAmount(value):hasUnclassified?null:exactAmount(zero);
 return {toss:channelAmount(channels.toss),nonToss:channelAmount(channels['non-toss']),
  unclassified:hasUnclassified?exactAmount(unclassified):null};
}

/** Management preview only. Uses the full selected period's Q=R-E, including
 * loss intervals. Only explicit team assignments are included. No cross-period
 * carry, employee eligibility approval, payment or payroll accrual is inferred. */
export function calculateIncentiveSettlement(input:IncentivePeriod):IncentiveSettlementResult{
 const period=incentivePeriodSchema.parse(input);
 const coverage=sourceCoverage(period),totals=financials(period);
 const hasData=coverage.hasData;
 const orderedRows=[...period.rows].sort((left,right)=>left.from.localeCompare(right.from));
 return {
  period:{id:period.id,label:period.label,from:period.from,to:period.to,paymentDueDate:period.paymentDueDate},
  coverage,
  totals:{
   revenue:hasData?exactAmount(totals.revenue):null,
   eligibleCosts:hasData?checkedMoney(totals.costs):null,
   profit:hasData?exactAmount(totals.profit):null,
   distributableBase:hasData?exactAmount(totals.distributableBase):null,
   personalTotal:hasData?checkedMoney(totals.personalTotal):null,
   teamPoolAmount:hasData?checkedMoney(totals.teamPool):null,
   totalAllocation:hasData?checkedMoney(totals.totalAllocation):null,
  },
  people:period.people.map((person,index)=>({
   ...person,personalAmount:hasData?checkedMoney(totals.personal[index]):null,
   teamAmount:hasData&&totals.team?checkedMoney(totals.team[index]):null,
   totalAmount:hasData?checkedMoney(totals.payouts[index]):null,
  })),
  monthlyAllocations:monthlyAllocations(period,orderedRows),
  rows:orderedRows.map(row=>{
   const {revenue,baseRevenue,originalRevenue,costs}=rowAmounts(row);
   const revenueLines=row.breakdown?.revenue??[];
   const costLines=row.breakdown?.cost??[];
   // The itemized source explains the stored baseline. It never adds a second charge.
   const revenueBreakdownDifference=revenueLines.length
    ?exactAmount(add(originalRevenue,fraction(-revenueLines.reduce((sum,line)=>sum+BigInt(line.amount),ZERO))))
    :null;
   const costBreakdownDifference=costLines.length
    ?row.eligibleCosts-costLines.reduce((sum,line)=>sum+line.amount,0)
    :null;
   return {id:row.id,from:row.from,to:row.to,revenue:exactAmount(revenue),eligibleCosts:checkedMoney(costs),
    baseRevenue:exactAmount(baseRevenue),baseEligibleCosts:row.eligibleCosts,
    sourceRevenue:exactAmount(originalRevenue),
    vatDeduction:row.revenueBasis?exactAmount(add(originalRevenue,multiply(baseRevenue,-ONE))):null,
    revenueBreakdownDifference,costBreakdownDifference,
    ...(row.breakdown?{breakdown:row.breakdown}:{}),
    ...(row.revenueBasis?{revenueBasis:row.revenueBasis}:{}),
    profit:exactAmount(add(revenue,fraction(-costs))),status:row.status,source:row.source,note:row.note,
    adjustments:row.adjustments??[]};
  }),
 };
}
