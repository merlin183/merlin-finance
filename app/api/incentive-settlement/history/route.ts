import {authenticated} from '@/lib/supabase/server';
import {
  incentiveHistoryDefaultLimit,
  incentiveHistoryQuerySchema,
  projectIncentiveHistory,
} from '@/lib/finance/incentive-history';

const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};

function failure(error:string,status:number){
  return Response.json({error},{status,headers});
}

export async function GET(request:Request){
  const url=new URL(request.url);
  const entries=[...url.searchParams.entries()];
  if(url.search.length>2048||new Set(entries.map(([key])=>key)).size!==entries.length){
    return failure('정산 이력 조회 조건을 확인해 주세요.',400);
  }
  const query=incentiveHistoryQuerySchema.safeParse(Object.fromEntries(entries));
  if(!query.success)return failure('정산 이력 조회 조건을 확인해 주세요.',400);
  const {periodId,beforeVersion,limit=incentiveHistoryDefaultLimit}=query.data;

  try {
    const {db}=await authenticated();
    const {data,error}=await db.rpc('fd_incentive_settlement_history',{
      p_period_id:periodId,
      p_before_version:beforeVersion??null,
      p_limit:limit,
    }).abortSignal(request.signal);
    if(error?.message.includes('INCENTIVE_ACCESS_REQUIRED'))return failure('인센티브 정산 이력은 지정된 관리자만 볼 수 있습니다.',403);
    if(error?.message.includes('INCENTIVE_INVALID_ROWS'))return failure('정산 기간과 이력 조회 위치를 확인해 주세요.',400);
    if(error?.code==='PGRST202'||error?.code==='42883')return failure('변경 이력 조회가 아직 연결되지 않았습니다.',501);
    if(error)return failure('정산 이력을 불러오지 못했습니다.',503);

    const result=projectIncentiveHistory(data);
    if(result.period.id!==periodId||result.revisions.length>limit
      ||(beforeVersion!==undefined&&result.revisions.some(item=>item.version>=beforeVersion))){
      return failure('조회한 정산 이력의 범위를 확인하지 못했습니다.',503);
    }
    return Response.json(result,{headers});
  } catch(error) {
    if(error instanceof Error&&error.message==='UNAUTHORIZED')return failure('로그인이 필요합니다.',401);
    if(error instanceof Error&&error.message==='ADMIN_REQUIRED')return failure('관리자 권한이 필요합니다.',403);
    return failure('정산 이력을 불러오지 못했습니다.',503);
  }
}
