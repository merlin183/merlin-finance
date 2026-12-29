import {z} from 'zod';
import {insuranceAdvanceMonth} from './incentive-bank-review';
import {
  calculateIncentiveSettlement,
  incentivePeriodSchema,
  incentiveRowSchema,
  type IncentiveAdjustment,
  type IncentiveExactAmount,
  type IncentiveSettlementResult,
} from './incentive-settlement';

const maxVersion=2147483647;
export const incentiveHistoryDefaultLimit=20;
export const incentiveHistoryMaxLimit=25;

const revisionVersion=z.number().int().min(2).max(maxVersion);
const storedRows=z.array(incentiveRowSchema).max(366);
const historySchema=z.object({
  version:z.number().int().positive().max(maxVersion),
  period:incentivePeriodSchema,
  revisions:z.array(z.object({
    version:revisionVersion,
    savedAt:z.string().datetime({offset:true}),
    beforeRows:storedRows,
    afterRows:storedRows,
  }).strict()).max(incentiveHistoryMaxLimit),
  nextBeforeVersion:revisionVersion.nullable(),
}).strict().superRefine((history,context)=>{
  if(history.revisions.some((item,index,items)=>item.version>history.version||(index>0&&item.version>=items[index-1].version))){
    context.addIssue({code:z.ZodIssueCode.custom,message:'저장된 이력을 최신순으로 확인할 수 없습니다.'});
  }
  if(history.nextBeforeVersion!==null&&history.nextBeforeVersion!==history.revisions.at(-1)?.version){
    context.addIssue({code:z.ZodIssueCode.custom,message:'이력의 다음 조회 위치를 확인할 수 없습니다.'});
  }
});

export const incentiveHistoryQuerySchema=z.object({
  periodId:z.string().min(1).max(80).refine(value=>value===value.trim()),
  beforeVersion:z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(revisionVersion).optional(),
  limit:z.string().regex(/^[1-9]\d?$/).transform(Number).pipe(z.number().int().min(1).max(incentiveHistoryMaxLimit)).optional(),
}).strict();

type HistoryValue<T>={before:T|null;after:T|null};
type RowRange=Pick<IncentiveSettlementResult['rows'][number],'from'|'to'>;
type SettlementRow=IncentiveSettlementResult['rows'][number];
type HistoryAdjustment=IncentiveAdjustment&{classification:'insurance-advance'|null};

export type IncentiveHistoryEstimate=Pick<IncentiveSettlementResult['totals'],
  'revenue'|'eligibleCosts'|'profit'|'distributableBase'|'teamPoolAmount'|'totalAllocation'> & {
  people:(Pick<IncentiveSettlementResult['people'][number],'id'|'label'|'personalAmount'>&{totalAmount?:number|null})[];
};

export type IncentiveHistoryRow={
  id:string;
  change:'added'|'removed'|'changed';
  range:HistoryValue<RowRange>;
  baseRevenue?:HistoryValue<IncentiveExactAmount>;
  baseCost?:HistoryValue<number>;
  sourceRevenue?:HistoryValue<IncentiveExactAmount>;
  adjustments:({change:'added'|'removed'|'updated'|'classification'}&HistoryValue<HistoryAdjustment>)[];
  evidence:({field:'source'|'note'|'status'|'revenueBasis'}&HistoryValue<string>)[];
};

export type IncentiveHistoryRevision={
  version:number;
  savedAt:string;
  before:IncentiveHistoryEstimate;
  after:IncentiveHistoryEstimate;
  rows:IncentiveHistoryRow[];
};

export type IncentiveHistoryResponse={
  version:number;
  period:{id:string;label:string};
  estimatesBasis:'current-contract';
  revisions:IncentiveHistoryRevision[];
  nextBeforeVersion:number|null;
};

const rowRange=(row:SettlementRow|undefined):RowRange|null=>row?{from:row.from,to:row.to}:null;
const sameRange=(before:SettlementRow|undefined,after:SettlementRow|undefined)=>before?.from===after?.from&&before?.to===after?.to;
const sameExact=(before:IncentiveExactAmount|null,after:IncentiveExactAmount|null)=>
  before?.numerator===after?.numerator&&before?.denominator===after?.denominator;

function projectAdjustment(adjustment:IncentiveAdjustment):HistoryAdjustment{
  const {id,kind,amount,note}=adjustment;
  return {id,kind,amount,note,classification:kind==='cost'&&insuranceAdvanceMonth(id)?'insurance-advance':null};
}

function sameAdjustment(before:HistoryAdjustment,after:HistoryAdjustment){
  return before.kind===after.kind&&before.amount===after.amount&&before.note===after.note;
}

function onlyDesignatesInsurance(before:HistoryAdjustment,after:HistoryAdjustment){
  return before.kind==='cost'&&!before.id.startsWith('clobe-bank:')&&!after.id.startsWith('clobe-bank:')
    &&before.classification!==after.classification&&sameAdjustment(before,after);
}

function adjustmentChanges(before:SettlementRow|undefined,after:SettlementRow|undefined):IncentiveHistoryRow['adjustments']{
  const prior=new Map((before?.adjustments??[]).map(item=>[item.id,projectAdjustment(item)]));
  const next=new Map((after?.adjustments??[]).map(item=>[item.id,projectAdjustment(item)]));
  const removed=[...prior.values()].filter(item=>!next.has(item.id));
  const added=[...next.values()].filter(item=>!prior.has(item.id));
  const paired=new Set<string>();
  const changes:IncentiveHistoryRow['adjustments']=[];
  for(const item of prior.values()){
    const sameId=next.get(item.id);
    if(sameId){
      if(!sameAdjustment(item,sameId))changes.push({change:'updated',before:item,after:sameId});
      continue;
    }
    const matches=added.filter(candidate=>onlyDesignatesInsurance(item,candidate));
    if(matches.length===1&&removed.filter(candidate=>onlyDesignatesInsurance(candidate,matches[0])).length===1){
      changes.push({change:'classification',before:item,after:matches[0]});
      paired.add(matches[0].id);
    }else{
      changes.push({change:'removed',before:item,after:null});
    }
  }
  for(const item of added)if(!paired.has(item.id))changes.push({change:'added',before:null,after:item});
  return changes;
}

function evidenceChanges(before:SettlementRow|undefined,after:SettlementRow|undefined):IncentiveHistoryRow['evidence']{
  // Historic snapshots contain the recorded memo and source, without the
  // separately configured, current itemized evidence.
  const state=(row:SettlementRow|undefined)=>row?(row.status==='reviewed'?'검토 완료':'초안'):null;
  const revenueBasis=(row:SettlementRow|undefined)=>{
    if(!row)return null;
    return row.revenueBasis?`부가세 포함 원본 · 세율 ${row.revenueBasis.vatBps/100}%`:'부가세 제외 기준';
  };
  const fields:IncentiveHistoryRow['evidence']=[
    {field:'source',before:before?.source??null,after:after?.source??null},
    {field:'note',before:before?.note||null,after:after?.note||null},
    {field:'status',before:state(before),after:state(after)},
    {field:'revenueBasis',before:revenueBasis(before),after:revenueBasis(after)},
  ];
  return fields.filter(field=>field.before!==field.after);
}

function rowChanges(id:string,before:SettlementRow|undefined,after:SettlementRow|undefined):IncentiveHistoryRow|undefined{
  const baseRevenue={before:before?.baseRevenue??null,after:after?.baseRevenue??null};
  const baseCost={before:before?.baseEligibleCosts??null,after:after?.baseEligibleCosts??null};
  const sourceRevenue={before:before?.sourceRevenue??null,after:after?.sourceRevenue??null};
  const baseRevenueChanged=!sameExact(baseRevenue.before,baseRevenue.after);
  const sourceRevenueChanged=!sameExact(sourceRevenue.before,sourceRevenue.after);
  const sourceDiffersFromBase=!sameExact(sourceRevenue.before,baseRevenue.before)||!sameExact(sourceRevenue.after,baseRevenue.after);
  const adjustments=adjustmentChanges(before,after);
  const evidence=evidenceChanges(before,after);
  if(sameRange(before,after)&&!baseRevenueChanged&&baseCost.before===baseCost.after&&!sourceRevenueChanged&&!adjustments.length&&!evidence.length){
    return undefined;
  }
  return {
    id,
    change:before?(after?'changed':'removed'):'added',
    range:{before:rowRange(before),after:rowRange(after)},
    ...(baseRevenueChanged?{baseRevenue}:{}),
    ...(baseCost.before!==baseCost.after?{baseCost}:{}),
    ...(sourceRevenueChanged&&sourceDiffersFromBase?{sourceRevenue}:{}),
    adjustments,evidence,
  };
}

function estimateSnapshot(result:IncentiveSettlementResult):IncentiveHistoryEstimate{
  const {revenue,eligibleCosts,profit,distributableBase,teamPoolAmount,totalAllocation}=result.totals;
  return {revenue,eligibleCosts,profit,distributableBase,teamPoolAmount,totalAllocation,
    people:result.people.map(({id,label,personalAmount,teamShareBps,totalAmount})=>({
      id,label,personalAmount,...(teamShareBps===undefined?{}:{totalAmount}),
    })),
  };
}

/** Recompute saved before/after rows with the selected period's current terms. */
export function projectIncentiveHistory(input:unknown):IncentiveHistoryResponse{
  const history=historySchema.parse(input);
  return {
    version:history.version,
    period:{id:history.period.id,label:history.period.label},
    estimatesBasis:'current-contract',
    revisions:history.revisions.map(({version,savedAt,beforeRows,afterRows})=>{
      const before=calculateIncentiveSettlement({...history.period,rows:beforeRows});
      const after=calculateIncentiveSettlement({...history.period,rows:afterRows});
      const prior=new Map(before.rows.map(row=>[row.id,row]));
      const next=new Map(after.rows.map(row=>[row.id,row]));
      const rowIds=new Set([...prior.keys(),...next.keys()]);
      const rows=[...rowIds].flatMap(id=>rowChanges(id,prior.get(id),next.get(id))??[]);
      return {version,savedAt,before:estimateSnapshot(before),after:estimateSnapshot(after),rows};
    }),
    nextBeforeVersion:history.nextBeforeVersion,
  };
}
