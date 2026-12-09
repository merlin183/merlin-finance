import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const migration = new URL('../supabase/migrations/20261209025600_incentive_settlement_workspace.sql', import.meta.url);
const adjustmentsMigration = new URL('../supabase/migrations/20261209033412_incentive_monthly_adjustments.sql', import.meta.url);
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

test('정산 자료는 별도 허가된 활성 관리자만 읽고 충돌 없이 누적하며 계약 조건을 보존한다', async () => {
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
    await db.query('insert into private.finance_incentive_books(owner_id,business_id,periods) values ($1,$2,$3::jsonb)',
      [owner,business,JSON.stringify([samplePeriod])]);
    await db.query('insert into private.finance_incentive_access values ($1,$2)', [owner,editor]);

    const actor = async (uid) => db.query("select set_config('test.actor',$1,false)", [uid]);
    const read = async () => (await db.query('select public.fd_incentive_settlement_read() as book')).rows[0].book;
    const save = async (rows, version=1) => (await db.query(
      'select public.fd_incentive_settlement_save($1,$2::jsonb,$3) as book',
      ['sample-period',JSON.stringify(rows),version],
    )).rows[0].book;
    await db.exec('set role anon');
    await assert.rejects(read, /permission denied/);
    await db.exec('set role authenticated');
    await actor(otherAdmin);
    await assert.rejects(read, /INCENTIVE_ACCESS_REQUIRED/);
    await assert.rejects(() => save([firstRow]), /INCENTIVE_ACCESS_REQUIRED/);
    await actor(editor);
    await assert.rejects(() => db.query('select * from private.finance_incentive_books'), /permission denied/);
    assert.deepEqual(await read(), {businessName:'가상 사업장', version:1, periods:[samplePeriod]});

    const secondRow = {...firstRow,id:'second',from:'2021-02-01',to:'2021-02-28'};
    const secondRows = [firstRow,secondRow];
    await assert.rejects(() => save([{...firstRow,from:'2021-02-30'}]), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => save([firstRow,{...secondRow,from:'2021-01-31'}]), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => save([]), /INCENTIVE_INVALID_ROWS/);
    await assert.rejects(() => save([{...firstRow,paymentOverride:100000}]), /INCENTIVE_INVALID_ROWS/);
    const saved = await save(secondRows);
    assert.equal(saved.version, 2);
    assert.deepEqual(saved.periods, [{...samplePeriod,rows:secondRows}]);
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
    assert.deepEqual(adjusted.periods,[{...samplePeriod,rows:adjustedRows}]);
    assert.deepEqual(await read(),adjusted);
    assert.deepEqual(await save(adjustedRows,3),adjusted);
    await assert.rejects(() => save(secondRows,2), /INCENTIVE_STALE/);

    await db.exec('reset role');
    const {rows} = await db.query('select version, previous_rows from private.finance_incentive_revisions order by version');
    assert.deepEqual(rows,[{version:1,previous_rows:[firstRow]},{version:2,previous_rows:secondRows}]);
    await db.query('delete from private.sample_active_admins where actor=$1',[editor]);
    await db.exec('set role authenticated');
    await assert.rejects(read,/INCENTIVE_ACCESS_REQUIRED/);
  } finally {
    await db.close();
  }
});
