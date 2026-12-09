begin;

create table private.finance_incentive_books (
  owner_id uuid primary key,
  business_id uuid not null,
  periods jsonb not null check (jsonb_typeof(periods) = 'array' and octet_length(periods::text) <= 524288),
  version integer not null default 1 check (version > 0),
  foreign key (owner_id, business_id) references public.fd_businesses (owner_id, id) on delete restrict
);

create table private.finance_incentive_access (
  owner_id uuid not null references private.finance_incentive_books(owner_id),
  user_id uuid not null references auth.users(id),
  primary key (owner_id, user_id)
);

create table private.finance_incentive_revisions (
  owner_id uuid not null references private.finance_incentive_books(owner_id),
  version integer not null,
  actor_id uuid not null,
  period_id text not null,
  previous_rows jsonb not null,
  saved_at timestamptz not null default now(),
  primary key (owner_id, version)
);

alter table private.finance_incentive_books enable row level security;
alter table private.finance_incentive_access enable row level security;
alter table private.finance_incentive_revisions enable row level security;
revoke all on private.finance_incentive_books, private.finance_incentive_access, private.finance_incentive_revisions
  from public, anon, authenticated;

create function private.finance_incentive_owner() returns uuid
language sql stable security definer set search_path = '' as $$
  select a.owner_id from private.finance_incentive_access a
  where a.user_id = (select auth.uid()) and a.owner_id = private.finance_workspace_owner();
$$;

create function private.finance_incentive_read() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  scope_owner uuid := private.finance_incentive_owner();
  result jsonb;
begin
  if scope_owner is null then raise exception 'INCENTIVE_ACCESS_REQUIRED'; end if;
  select jsonb_build_object('businessName', b.name, 'version', i.version, 'periods', i.periods)
    into result
  from private.finance_incentive_books i
  join public.fd_businesses b on b.owner_id = i.owner_id and b.id = i.business_id
  where i.owner_id = scope_owner;
  return result;
end;
$$;

create function private.finance_incentive_save(p_period_id text, p_rows jsonb, p_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  scope_owner uuid := private.finance_incentive_owner();
  current_book private.finance_incentive_books;
  target_period jsonb;
  target_index integer;
  entry jsonb;
  min_date date;
  max_date date;
  through_today date := (now() at time zone 'Asia/Seoul')::date;
begin
  if scope_owner is null then raise exception 'INCENTIVE_ACCESS_REQUIRED'; end if;
  if p_period_id is null or length(p_period_id) not between 1 and 80 or p_version is null
     or jsonb_typeof(p_rows) is distinct from 'array' or octet_length(p_rows::text) > 262144 then
    raise exception 'INCENTIVE_INVALID_ROWS';
  end if;
  if jsonb_array_length(p_rows) > 366 then raise exception 'INCENTIVE_INVALID_ROWS'; end if;

  select * into current_book from private.finance_incentive_books where owner_id = scope_owner for update;
  if current_book.version is distinct from p_version then raise exception 'INCENTIVE_STALE'; end if;
  select item, (idx - 1)::integer into strict target_period, target_index
    from jsonb_array_elements(current_book.periods) with ordinality as p(item, idx)
    where item->>'id' = p_period_id;
  min_date := (target_period->>'from')::date;
  max_date := least((target_period->>'to')::date, through_today);

  for entry in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(entry) is distinct from 'object' then raise exception 'INCENTIVE_INVALID_ROWS'; end if;
    if (entry - array['id','from','to','revenue','eligibleCosts','status','source','note','revenueBasis']) <> '{}'::jsonb
       or jsonb_typeof(entry->'id') is distinct from 'string' or length(btrim(entry->>'id')) not between 1 and 80
       or entry->>'id' <> btrim(entry->>'id')
       or coalesce(entry->>'from','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or coalesce(entry->>'to','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or jsonb_typeof(entry->'revenue') is distinct from 'string'
       or coalesce(entry->>'revenue','') !~ '^-?(0|[1-9][0-9]{0,12})(\.[0-9]{1,6})?$'
       or jsonb_typeof(entry->'eligibleCosts') is distinct from 'number'
       or coalesce(entry->>'eligibleCosts','') !~ '^[0-9]{1,13}$'
       or coalesce(entry->>'status','') not in ('draft','reviewed')
       or jsonb_typeof(entry->'source') is distinct from 'string' or length(btrim(entry->>'source')) not between 1 and 500
       or entry->>'source' <> btrim(entry->>'source')
       or jsonb_typeof(entry->'note') is distinct from 'string' or length(entry->>'note') > 2000 then
      raise exception 'INCENTIVE_INVALID_ROWS';
    end if;
    if (entry->>'from')::date < min_date or (entry->>'to')::date > max_date
       or (entry->>'from')::date > (entry->>'to')::date then raise exception 'INCENTIVE_INVALID_ROWS'; end if;
    if entry ? 'revenueBasis' then
      if jsonb_typeof(entry->'revenueBasis') is distinct from 'object'
         or coalesce(entry->'revenueBasis'->>'kind','') <> 'gross-vat-inclusive'
         or jsonb_typeof(entry->'revenueBasis'->'vatBps') is distinct from 'number'
         or coalesce(entry->'revenueBasis'->>'vatBps','') !~ '^[0-9]{1,5}$' then
        raise exception 'INCENTIVE_INVALID_ROWS';
      end if;
      if ((entry->'revenueBasis') - array['kind','vatBps']) <> '{}'::jsonb
         or (entry->'revenueBasis'->>'vatBps')::integer > 10000 then raise exception 'INCENTIVE_INVALID_ROWS'; end if;
    end if;
  end loop;

  if exists (
    select 1 from jsonb_array_elements(p_rows) as r(entry)
    group by r.entry->>'id' having count(*) > 1
  ) or exists (
    select 1 from (
      select (r.entry->>'from')::date as starts,
        lag((r.entry->>'to')::date) over (order by r.entry->>'from', r.entry->>'to') as previous_end
      from jsonb_array_elements(p_rows) as r(entry)
    ) as chronological where starts <= previous_end
  ) or exists (
    select 1 from jsonb_array_elements(target_period->'rows') as prior(entry)
    where not exists (select 1 from jsonb_array_elements(p_rows) as next(entry)
                       where next.entry->>'id' = prior.entry->>'id')
  ) then raise exception 'INCENTIVE_INVALID_ROWS'; end if;

  if p_rows is distinct from target_period->'rows' then
    insert into private.finance_incentive_revisions(owner_id, version, actor_id, period_id, previous_rows)
    values(scope_owner, current_book.version, auth.uid(), p_period_id, target_period->'rows');
    update private.finance_incentive_books
    set periods = jsonb_set(periods, array[target_index::text, 'rows'], p_rows, false), version = version + 1
    where owner_id = scope_owner;
  end if;
  return private.finance_incentive_read();
exception
  when no_data_found or too_many_rows or invalid_datetime_format or datetime_field_overflow then
    raise exception 'INCENTIVE_INVALID_ROWS';
end;
$$;

create function public.fd_incentive_settlement_read() returns jsonb
language sql stable security invoker set search_path = '' as $$ select private.finance_incentive_read() $$;

create function public.fd_incentive_settlement_save(p_period_id text, p_rows jsonb, p_version integer) returns jsonb
language sql security invoker set search_path = '' as $$ select private.finance_incentive_save(p_period_id,p_rows,p_version) $$;

revoke all on function private.finance_incentive_owner(), private.finance_incentive_read(),
  private.finance_incentive_save(text,jsonb,integer), public.fd_incentive_settlement_read(),
  public.fd_incentive_settlement_save(text,jsonb,integer) from public, anon, authenticated;
grant execute on function private.finance_incentive_read(), private.finance_incentive_save(text,jsonb,integer),
  public.fd_incentive_settlement_read(), public.fd_incentive_settlement_save(text,jsonb,integer) to authenticated;

commit;
