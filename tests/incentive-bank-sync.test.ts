import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clobeInsuranceCoverageMonth, IncentiveBankError, incentiveBankTransactionsHandler,
  signIncentiveBankEvidence, verifyIncentiveBankEvidence, type IncentiveBankMapping,
} from '../lib/clobe/incentive-bank-source';
import type {ClobeReadSession} from '../lib/clobe/mcp';
import {insuranceAdvanceId, validateIncentiveBankSave, type IncentiveBankEvidence, type IncentiveBankSnapshot} from '../lib/finance/incentive-bank-review';
import type {IncentivePeriod, IncentiveRow} from '../lib/finance/incentive-settlement';

const origin = 'https://finance.example';
const now = () => Date.parse('2026-12-08T16:00:00Z');
const main: IncentiveBankMapping = {
  accountId:'30000000-0000-4000-8000-000000000001', account:'정산 통장', companyId:'linked-company', bankAccountId:41,
};
const reserve: IncentiveBankMapping = {
  accountId:'30000000-0000-4000-8000-000000000002', account:'운영 통장', companyId:'linked-company', bankAccountId:42,
};
const account = (bankAccountId:number,currencyCode='KRW') => ({
  bankAccountId, accountName:'은행', currencyCode, isHidden:false, displayAccountNumber:'5671234',
});
const providerRow = (transactionId:number, accountId:number, incoming:boolean, date = '2026-10-06') => ({
  transactionId, accountId, transactionAt:`${date}T10:30:55.00`,
  transactionName:incoming?'정산 입금':'운영 출금', transactionDescription:'은행 적요',
  inAmount:incoming?2000:0, outAmount:incoming?0:900, afterBalance:10000,
  category:incoming?'매출':null,
});
const page = (content:ReturnType<typeof providerRow>[], totalElements:number|null, nextCursor:string|null = null) => ({
  content,totalElements,nextCursor,hasNext:nextCursor!==null,
});
function fake(
  readPage: (input:Record<string,unknown>) => unknown,
  options:{
    accounts?:ReturnType<typeof account>[]; collected?:string; failed?:boolean; unmapped?:boolean;
    mappings?:IncentiveBankMapping[];from?:string;to?:string;clock?:()=>number;
    insuranceCoverage?:{months:Set<string>;sign:(periodId:string,evidence:Omit<IncentiveBankEvidence,'signature'>)=>string};
  } = {},
) {
  const calls: {tool:string; input?:Record<string,unknown>}[] = [];
  const authorized: string[] = [];
  let closeCount = 0;
  const session: ClobeReadSession = {
    async call(tool,input) {
      calls.push({tool,input});
      if (tool === 'get_my_context') return {companies:[
        {companyId:'linked-company',companyName:'정산 사업자',role:'MASTER'},
        {companyId:'other-company',companyName:'다른 사업자',role:'MASTER'},
      ]};
      if (tool === 'get_bank_accounts') return {accounts:options.accounts ?? [account(41),account(42)]};
      if (tool === 'get_scraping_status') return {
        overallStatus:options.failed ? 'ERROR' : 'SUCCESS',
        assets:[{category:'BANK',label:'은행',status:options.failed ? 'ERROR' : 'SUCCESS',
          scrapedAt:options.collected ?? '2026-12-09T00:30:00+09:00'}],
      };
      if (tool === 'get_labeled_transactions') return readPage(input ?? {});
      throw Error('Unexpected test tool');
    },
    async close(){closeCount++;},
  };
  const handler = incentiveBankTransactionsHandler({
    getOrigin:() => origin, now:options.clock??now,
    async authorize(periodId) {
      authorized.push(periodId);
      return {from:options.from??'2026-10-01',to:options.to??'2026-12-31',mappings:options.mappings ?? [main],
        unmapped:options.unmapped ?? false, insuranceCoverage:options.insuranceCoverage, openSession:async () => session};
    },
  });
  return {handler,calls,authorized,closed:() => closeCount};
}

function request(value:unknown = {periodId:'sample-quarter'}, refererOrigin = origin) {
  return new Request(`${origin}/api/incentive-settlement/bank-transactions`, {
    method:'POST', headers:{origin:refererOrigin, 'content-type':'application/json'}, body:JSON.stringify(value),
  });
}

const snapshot = async (response: Response) => await response.json() as IncentiveBankSnapshot;

test('정산 기간 전체를 서울 기준 현재일까지 읽고 입금·출금을 계좌 고유 ID와 함께 반환한다', async () => {
  const {handler,calls,authorized,closed} = fake(input => input.cursor === 'second'
    ? page([providerRow(124,41,false,'2026-12-07')],2)
    : page([providerRow(123,41,true)],2,'second'));
  const response = await handler(request());
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  const preview = await snapshot(response);
  assert.deepEqual(authorized,['sample-quarter']);
  assert.deepEqual([preview.periodId,preview.from,preview.to,preview.complete],['sample-quarter','2026-10-01','2026-12-09',true]);
  assert.deepEqual(calls.filter(call=>call.tool==='get_bank_accounts').map(call=>call.input),[{companyId:'linked-company'}]);
  const reads = calls.filter(call=>call.tool==='get_labeled_transactions').map(call=>call.input);
  assert.deepEqual(reads,[
    {companyId:'linked-company',accountId:41,startDate:'2026-10-01',endDate:'2026-12-09',size:100},
    {companyId:'linked-company',accountId:41,startDate:'2026-10-01',endDate:'2026-12-09',size:100,cursor:'second'},
  ]);
  assert.deepEqual(preview.rows,[
    {id:`clobe-bank:${main.accountId}:124`,date:'2026-12-07',time:'10:30:55',direction:'out',amount:900,account:'정산 통장',description:'운영 출금 · 은행 적요',category:null},
    {id:`clobe-bank:${main.accountId}:123`,date:'2026-10-06',time:'10:30:55',direction:'in',amount:2000,account:'정산 통장',description:'정산 입금 · 은행 적요',category:'매출'},
  ]);
  assert.equal(JSON.stringify(preview).includes('5671234'),false);
  assert.equal(closed(),1);
});

const bankProofKey=Buffer.alloc(32,7);
const bankProofScope={ownerId:'synthetic-owner',userId:'synthetic-user',periodId:'synthetic-following-contract'};
const bankProofClock=Date.parse('2028-01-20T05:00:00.000Z');

test('4대보험 귀속월은 입출금 원문의 기관과 유효한 귀속월이 함께 확인돼야 나온다',()=>{
  for(const type of ['국민건강','국민연금','고용보험','산재보험']){
    const description=`국민건강보험공단 · ${type}2712`;
    assert.equal(clobeInsuranceCoverageMonth({direction:'out',description}),'2027-12');
    assert.equal(clobeInsuranceCoverageMonth({direction:'in',description}),undefined);
  }
  for(const description of [
    '국민건강보험공단 · 국민건강','국민건강보험공단 · 국민연금2713','국민건강보험공단 · 고용보험2712 환급',
    '국민건강보험공단 · 원천세2712','다른 회사 · 산재보험2712','국민건강보험공단 · 보험료2712',
  ]){
    assert.equal(clobeInsuranceCoverageMonth({direction:'out',description}),undefined);
  }
});

test('다음 계약의 은행 조회는 일치하는 보험료를 기반영으로 표시하고 거래별 증거를 보존한다',async()=>{
  const row=(id:number,type:string)=>({...providerRow(id,41,false,'2028-01-12'),
    transactionName:'국민건강보험공단',transactionDescription:type});
  const {handler}=fake(()=>page([row(591,'국민건강2712'),row(592,'국민연금2712'),row(593,'고용보험2801')],3),{
    from:'2028-01-01',to:'2028-03-31',clock:()=>bankProofClock,collected:'2028-01-20T13:50:00+09:00',
    insuranceCoverage:{months:new Set(['2027-12']),sign:(periodId,evidence)=>signIncentiveBankEvidence({...bankProofScope,periodId},evidence,bankProofKey)},
  });
  const response=await handler(request({periodId:bankProofScope.periodId}));
  assert.equal(response.status,200);
  const preview=await snapshot(response);
  assert.deepEqual(preview.rows.map(row=>[row.insuranceMonth,row.coveredInsuranceMonth]),
    [['2027-12','2027-12'],['2027-12','2027-12'],['2028-01',undefined]]);
  for(const row of preview.rows){
    assert.ok(row.proof);
    assert.ok(verifyIncentiveBankEvidence(bankProofScope,{
      id:row.id,insuranceMonth:row.insuranceMonth,fetchedAt:preview.fetchedAt,signature:row.proof,
    },bankProofClock,bankProofKey));
    assert.equal(row.amount,900);
  }
});

test('은행 확인 증거는 사용자·정산 기간·거래·귀속월·발급 시각에 묶인다',()=>{
  const input={id:`clobe-bank:${main.accountId}:591`,insuranceMonth:'2027-12',fetchedAt:new Date(bankProofClock).toISOString()};
  const evidence={...input,signature:signIncentiveBankEvidence(bankProofScope,input,bankProofKey)};
  assert.equal(verifyIncentiveBankEvidence(bankProofScope,evidence,bankProofClock,bankProofKey),true);
  for(const scope of [
    {...bankProofScope,userId:'another-user'},
    {...bankProofScope,ownerId:'another-owner'},
    {...bankProofScope,periodId:'another-period'},
  ])assert.equal(verifyIncentiveBankEvidence(scope,evidence,bankProofClock,bankProofKey),false);
  for(const invalid of [
    {...evidence,id:`clobe-bank:${main.accountId}:592`},
    {...evidence,insuranceMonth:undefined},
    {...evidence,insuranceMonth:'2028-01'},
    {...evidence,fetchedAt:new Date(bankProofClock-1).toISOString()},
    {...evidence,signature:'00'},
  ])assert.equal(verifyIncentiveBankEvidence(bankProofScope,invalid,bankProofClock,bankProofKey),false);
  assert.equal(verifyIncentiveBankEvidence(bankProofScope,evidence,bankProofClock+7200001,bankProofKey),false);
  assert.equal(verifyIncentiveBankEvidence(bankProofScope,evidence,bankProofClock-1,bankProofKey),false);
});

test('유효한 은행 조회 뒤 다른 내역을 저장해도 증거를 재사용하면서 이미 반영한 귀속월은 최신 자료로 다시 검사한다',()=>{
  const bankRow:IncentiveRow={id:'booked-january',from:'2028-01-01',to:'2028-01-20',revenue:'0',eligibleCosts:0,
    status:'draft',source:'합성',note:'합성',adjustments:[]};
  const contract:IncentivePeriod={id:bankProofScope.periodId,label:'합성',from:'2028-01-01',to:'2028-03-31',
    paymentDueDate:'2028-04-01',basisBps:1000,teamBps:0,people:[{id:'example',label:'합성',personalBps:1000}],rows:[bankRow]};
  const originalAdvance:IncentivePeriod={...contract,id:'previous-period',from:'2027-10-01',to:'2027-12-31',
    rows:[{...bankRow,id:'earlier-month',from:'2027-10-01',to:'2027-10-31',
      adjustments:[{id:insuranceAdvanceId('2027-10'),kind:'cost',amount:1200,note:'10월 합성 비용'}]}]};
  const priorWithDesignation:IncentivePeriod={...originalAdvance,rows:[
    ...originalAdvance.rows,
    {...bankRow,id:'covered-month',from:'2027-12-01',to:'2027-12-16',
      adjustments:[{id:insuranceAdvanceId('2027-12'),kind:'cost',amount:1215,note:'12월 합성 비용'}]},
  ]};
  const input={id:`clobe-bank:${main.accountId}:591`,insuranceMonth:'2027-12',fetchedAt:new Date(bankProofClock).toISOString()};
  const evidence={...input,signature:signIncentiveBankEvidence(bankProofScope,input,bankProofKey)};
  const otherSave={id:'manual-cost',kind:'cost',amount:850,note:'다른 비용 저장'} as const;
  const latestBankRow={...bankRow,adjustments:[otherSave]};
  const latestContract={...contract,rows:[latestBankRow]};
  const updatedRows:IncentiveRow[]=[{...latestBankRow,adjustments:[otherSave,{id:input.id,kind:'cost',amount:390,note:'은행 납부'}]}];
  const verify=(proof:IncentiveBankEvidence)=>verifyIncentiveBankEvidence(bankProofScope,proof,bankProofClock+30000,bankProofKey);
  validateIncentiveBankSave([originalAdvance,latestContract],contract.id,updatedRows,evidence,verify);
  assert.throws(()=>validateIncentiveBankSave([priorWithDesignation,latestContract],contract.id,updatedRows,evidence,verify),/이미 정산에 반영/);
});

test('출처 일치와 작은 고정 입력만 허용해 연결 정보나 날짜를 직접 지정할 수 없다', async () => {
  const {handler,authorized,calls} = fake(() => page([],0));
  assert.equal((await handler(request({periodId:'quarter'},'https://other.example'))).status,403);
  assert.equal((await handler(request({periodId:'quarter',companyId:'arbitrary',from:'2026-01-01'}))).status,400);
  assert.equal((await handler(request({periodId:'a'.repeat(1300)}))).status,400);
  assert.deepEqual(authorized,[]);
  assert.deepEqual(calls,[]);
});

test('정산 권한이 없거나 연결된 통장이 없으면 Clobe 세션 없이 응답한다', async () => {
  const denied = incentiveBankTransactionsHandler({
    getOrigin:() => origin, now,
    authorize:async () => {throw new IncentiveBankError(403,'정산 접근 권한 없음');},
  });
  assert.equal((await denied(request())).status,403);
  const unavailable = fake(() => page([],0),{mappings:[]});
  const result = await unavailable.handler(request());
  assert.equal(result.status,200);
  assert.equal((await snapshot(result)).complete,false);
  assert.deepEqual(unavailable.calls,[]);
  assert.equal(unavailable.closed(),0);
});

test('오래된 수집 자료를 그대로 표시하되 완전한 범위로 표시하지 않는다', async () => {
  const fixture = fake(() => page([providerRow(123,41,true)],1), {collected:'2026-11-29T00:30:00+09:00',unmapped:true});
  const preview = await snapshot(await fixture.handler(request()));
  assert.equal(preview.rows.length,1);
  assert.equal(preview.complete,false);
  assert.match(preview.warnings.join(' '),/연결되지 않은 통장/);
  assert.match(preview.warnings.join(' '),/최신 수집 상태/);
});

test('충돌한 계좌 자료만 제외하고 정상 계좌의 전체 거래는 유지한다', async () => {
  const fixture = fake(input => {
    if (input.accountId === 42) return page([providerRow(222,42,false)],1);
    return page([providerRow(123,41,true)],2,input.cursor?'third':'second');
  }, {mappings:[main,reserve]});
  const preview = await snapshot(await fixture.handler(request()));
  assert.deepEqual(preview.rows.map(row=>row.id),[`clobe-bank:${reserve.accountId}:222`]);
  assert.equal(preview.complete,false);
  assert.match(preview.warnings.join(' '),/전체 페이지/);
  assert.equal(fixture.closed(),1);
});

test('전체 건수를 받지 못하거나 외화 연결인 경우 정확한 상태를 보여준다', async () => {
  const fixture = fake(() => page([providerRow(123,41,true)],null), {mappings:[main,reserve],accounts:[account(41),account(42,'USD')]});
  const preview = await snapshot(await fixture.handler(request()));
  assert.equal(preview.rows.length,1);
  assert.equal(preview.complete,false);
  assert.match(preview.warnings.join(' '),/전체 거래 건수/);
  assert.match(preview.warnings.join(' '),/외화 통장/);
});
