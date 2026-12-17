import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const migration = new URL('../supabase/migrations/20261209025600_incentive_settlement_workspace.sql', import.meta.url);
const adjustmentsMigration = new URL('../supabase/migrations/20261209033412_incentive_monthly_adjustments.sql', import.meta.url);
const historyMigration = new URL('../supabase/migrations/20261217084747_incentive_settlement_history.sql', import.meta.url);
const owner = '10000000-0000-4000-8000-000000000001';
const editor = '10000000-0000-4000-8000-000000000002';
const otherAdmin = '10000000-0000-4000-8000-000000000003';
const business = '20000000-0000-4000-8000-000000000001';
const firstRow = {
  id: 'first', from: '2021-01-01', to: '2021-01-31', revenue: '330000', eligibleCosts: 125000,
  status: 'draft', source: '합성 월별 자료', note: '', revenueBasis: {kind: 'gross-vat-inclusive', vatBps: 1000},
};
const samplePeriod = {
  id: 'sample-period', label: '합성 정산', from: '2021-01-01', to: '2021-03-31', paymentDueDate: '2021-05-15',
  basisBps: 8500, teamBps: 500, people: [{id: 'sample-person', label: '가상 참여자', personalBps: 300}], rows: [firstRow],
};
const otherPeriodRow = {...firstRow, id: 'other-first', from: '2021-04-01', to: '2021-04-30'};
const otherPeriod = {
  ...samplePeriod, id: 'other-period', from: '2021-04-01', to: '2021-06-30',
  paymentDueDate: '2021-08-15', rows: [otherPeriodRow],
};

test('정산 저장과 기간별 변경 이력은 별도 허가된 활성 관리자만 사용할 수 있다', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth; create schema private;
      grant usage on schema private to authenticated;
      create table auth.users(id uuid primary key);
      insert into auth.users values ('${owner}'), ('${editor}'), ('${otherAdmin}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('test.actor', true), '')::uuid
      $$;
      create table public.fd_businesses(owner_id uuid, id uuid, name text, unique(owner_id,id));
      insert into public.fd_businesses values ('${owner}', '${business}', '가상 사업장');
      create table private.sample_active_admins(actor uuid primary key);
      insert into private.sample_active_admins values ('${editor}'), ('${otherAdmin}');
      create function private.finance_workspace_owner() returns uuid language sql stable security definer set search_path='' as $$
        select '${owner}'::uuid from private.sample_active_admins where actor=auth.uid()
      $$;
    `);
    await db.exec(await readFile(migration, 'utf8'));
    await db.exec(await readFile(adjustmentsMigration, 'utf8'));
    await db.exec(await readFile(historyMigration, 'utf8'));
    await db.query('insert into private.finance_incentive_books(owner_id,business_id,periods) values ($1,$2,$3::jsonb)',
      [owner,business,JSON.stringify([samplePeriod,otherPeriod])]);
    await db.query('insert into private.finance_incentive_access values ($1,$2)', [owner,editor]);

    const actor = async (uid) => db.query("select set_config('test.actor',$1,false)", [uid]);
    const read = async () => (await db.query('select public.fd_incentive_settlement_read() as book')).rows[0].book;
    const save = async (rows, version=1, periodId=samplePeriod.id) => (await db.query(
      'select public.fd_incentive_settlement_save($1,$2::jsonb,$3) as book',
      [periodId,JSON.stringify(rows),version],
    )).rows[0].book;
    const history = async (periodId=samplePeriod.id, before=null, limit=20) => (await db.query(
      'select public.fd_incentive_settlement_history($1,$2,$3) as history',
      [periodId,before,limit],
    )).rows[0].history;
    await db.exec('set role anon');
    await assert.rejects(read, /permission denied/);
    await assert.rejects(history, /permission denied/);
    await db.exec('set role authenticated');
    await assert.rejects(history, /INCENTIVE_ACCESS_REQUIRED/);
    await actor(otherAdmin);
    await assert.rejects(read, /INCENTIVE_ACCESS_REQUIRED/);
    await assert.rejects(history, /INCENTIVE_ACCESS_REQUIRED/);
    await assert.rejects(() => save([firstRow]), /INCENTIVE_ACCESS_REQUIRED/);
    await actor(editor);
    await assert.rejects(() => db.query('select * from private.finance_incentive_books'), /permission denied/);
    await assert.rejects(() => db.query('select * from private.finance_incentive_revisions'), /permission denied/);
    assert.deepEqual(await read(), {businessName:'가상 사업장', version:1, periods:[samplePeriod,otherPeriod]});
    assert.deepEqual(await history(), {version:1,period:samplePeriod,revisions:[],nextBeforeVersion:null});

    const secondRow = {...firstRow,id:'second',from:'2021-02-01',to:'2021-02-28'};
    const secondRows = [firstRow,secondRow];
    await assert.rejects(() => save([{...firstRow,from:'2021-02-30'}]), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => save([firstRow,{...secondRow,from:'2021-01-31'}]), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => save([]), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => save([{...firstRow,paymentOverride:100000}]), /INCENTIVE_INVALID_ROWS/);
    const saved = await save(secondRows);
    assert.equal(saved.version, 2);
    assert.deepEqual(saved.periods, [{...samplePeriod,rows:secondRows},otherPeriod]);
    assert.deepEqual(await read(), saved);
    assert.deepEqual(await save(secondRows,2), saved);
    await assert.rejects(() => save([firstRow]), /INCENTIVE_STALE/);

    const adjustment = {id:'card-cost',kind:'cost',amount:500,note:'합성 카드 비용'};
    const extraRevenue = {id:'sales-extra',kind:'revenue',amount:250,note:'합성 추가 매출'};
    const adjustedRows = [{...firstRow,adjustments:[adjustment,extraRevenue]}, secondRow];
    for (const invalid of [
      null, [adjustment, adjustment], [{...adjustment,amount:0}], [{...adjustment,amount:-1}],
      [{...adjustment,amount:1.2}], [{...adjustment,note:' '}], [{...adjustment,kind:'other'}],
      Array.from({length:51},(_,i)=>({...adjustment,id:`item-${i}`})),
    ]) {
      await assert.rejects(() => save([{...firstRow,adjustments:invalid},secondRow],2), /INCENTIVE_INVALID_ROWS/);
    }
    const adjusted = await save(adjustedRows,2);
    assert.equal(adjusted.version,3);
    assert.deepEqual(adjusted.periods,[{...samplePeriod,rows:adjustedRows},otherPeriod]);
    assert.deepEqual(await read(),adjusted);
    assert.deepEqual(await save(adjustedRows,3),adjusted);
    await assert.rejects(() => save(secondRows,2), /INCENTIVE_STALE/);

    const editedOtherRows = [{...otherPeriodRow, revenue:'420000'}];
    const latestSampleRows = [{...adjustedRows[0], eligibleCosts:126000}, secondRow];
    const latestOtherRows = [{...otherPeriodRow, revenue:'510000'}];
    assert.deepEqual(await history(otherPeriod.id), {version:3,period:otherPeriod,revisions:[],nextBeforeVersion:null});
    assert.equal((await save(editedOtherRows,3,otherPeriod.id)).version, 4);
    assert.equal((await save(latestSampleRows,4)).version, 5);
    assert.equal((await save(latestOtherRows,5,otherPeriod.id)).version, 6);

    const latestPeriod = {...samplePeriod, rows:latestSampleRows};
    const firstPage = await history(samplePeriod.id,null,2);
    assert.equal(firstPage.version, 6);
    assert.deepEqual(firstPage.period, latestPeriod);
    assert.equal(firstPage.nextBeforeVersion, 3);
    const revisionChanges = ({savedAt, ...change}) => {
      assert.ok(Number.isFinite(Date.parse(savedAt)));
      return change;
    };
    assert.deepEqual(firstPage.revisions.map(revisionChanges), [
      {version:5,beforeRows:adjustedRows,afterRows:latestSampleRows},
      {version:3,beforeRows:secondRows,afterRows:adjustedRows},
    ]);

    const lastPage = await history(samplePeriod.id,firstPage.nextBeforeVersion,2);
    assert.equal(lastPage.nextBeforeVersion, null);
    assert.deepEqual(lastPage.revisions.map(revisionChanges), [
      {version:2,beforeRows:[firstRow],afterRows:secondRows},
    ]);
    assert.deepEqual(await history(samplePeriod.id,2), {version:6,period:latestPeriod,revisions:[],nextBeforeVersion:null});

    const otherHistory = await history(otherPeriod.id,null,25);
    assert.deepEqual(otherHistory.period, {...otherPeriod,rows:latestOtherRows});
    assert.deepEqual(otherHistory.revisions.map(revisionChanges), [
      {version:6,beforeRows:editedOtherRows,afterRows:latestOtherRows},
      {version:4,beforeRows:[otherPeriodRow],afterRows:editedOtherRows},
    ]);
    assert.equal(otherHistory.nextBeforeVersion, null);
    const {rows: [defaultHistory]} = await db.query('select public.fd_incentive_settlement_history($1) as history',
      [otherPeriod.id]);
    assert.deepEqual(defaultHistory.history, otherHistory);
    await assert.rejects(() => history('unknown-period'), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => history(samplePeriod.id,1), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => history(samplePeriod.id,null,0), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => history(samplePeriod.id,null,26), /INCENTIVE_INVALID_ROWS/);

    await db.exec('reset role');
    const {rows} = await db.query('select version, previous_rows from private.finance_incentive_revisions order by version');
    assert.deepEqual(rows, [
      {version:1,previous_rows:[firstRow]},
      {version:2,previous_rows:secondRows},
      {version:3,previous_rows:[otherPeriodRow]},
      {version:4,previous_rows:adjustedRows},
      {version:5,previous_rows:editedOtherRows},
    ]);
    await db.query('delete from private.sample_active_admins where actor=$1',[editor]);
    await db.exec('set role authenticated');
    await assert.rejects(read,/INCENTIVE_ACCESS_REQUIRED/);
    await assert.rejects(history,/INCENTIVE_ACCESS_REQUIRED/);
  } finally {
    await db.close();
  }
});
