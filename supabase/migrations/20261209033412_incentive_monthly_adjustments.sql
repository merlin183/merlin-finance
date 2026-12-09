begin;

create or replace function private.finance_incentive_save(p_period_id text, p_rows jsonb, p_version integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  scope_owner uuid := private.finance_incentive_owner();
  current_book private.finance_incentive_books;
  target_period jsonb;
  target_index integer;
  entry jsonb;
  adjustment jsonb;
  recognized_cost numeric := 0;
  recognized_revenue numeric := 0;
  distribution_base numeric;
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
    if (entry - array['id','from','to','revenue','eligibleCosts','status','source','note','revenueBasis','adjustments']) <> '{}'::jsonb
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

    recognized_cost := recognized_cost + (entry->>'eligibleCosts')::numeric;
    recognized_revenue := recognized_revenue
      + (entry->>'revenue')::numeric * 10000 / (10000 + coalesce((entry->'revenueBasis'->>'vatBps')::integer, 0));
    if entry ? 'adjustments' then
      if jsonb_typeof(entry->'adjustments') is distinct from 'array' then raise exception 'INCENTIVE_INVALID_ROWS'; end if;
      if jsonb_array_length(entry->'adjustments') > 50 then raise exception 'INCENTIVE_INVALID_ROWS'; end if;
      for adjustment in select value from jsonb_array_elements(entry->'adjustments') loop
        if jsonb_typeof(adjustment) is distinct from 'object' then raise exception 'INCENTIVE_INVALID_ROWS'; end if;
        if (adjustment - array['id','kind','amount','note']) <> '{}'::jsonb
           or jsonb_typeof(adjustment->'id') is distinct from 'string'
           or length(btrim(adjustment->>'id')) not between 1 and 80
           or adjustment->>'id' <> btrim(adjustment->>'id')
           or coalesce(adjustment->>'kind','') not in ('revenue','cost')
           or jsonb_typeof(adjustment->'amount') is distinct from 'number'
           or coalesce(adjustment->>'amount','') !~ '^[1-9][0-9]{0,12}$'
           or jsonb_typeof(adjustment->'note') is distinct from 'string'
           or length(btrim(adjustment->>'note')) not between 1 and 500
           or adjustment->>'note' <> btrim(adjustment->>'note') then
          raise exception 'INCENTIVE_INVALID_ROWS';
        end if;
        if adjustment->>'kind' = 'cost' then
          recognized_cost := recognized_cost + (adjustment->>'amount')::numeric;
        else
          recognized_revenue := recognized_revenue + (adjustment->>'amount')::numeric;
        end if;
      end loop;
      if exists (
        select 1 from jsonb_array_elements(entry->'adjustments') a
        group by a->>'id' having count(*) > 1
      ) then raise exception 'INCENTIVE_INVALID_ROWS'; end if;
    end if;
  end loop;
  distribution_base := greatest(recognized_revenue - recognized_cost, 0) * (target_period->>'basisBps')::numeric / 10000;
  if recognized_cost > 9007199254740991 or abs(recognized_revenue) > 9007199254740991
     or round(distribution_base * (target_period->>'teamBps')::numeric / 10000)
        + (select sum(round(distribution_base * (p->>'personalBps')::numeric / 10000))
           from jsonb_array_elements(target_period->'people') p) > 9007199254740991 then
    raise exception 'INCENTIVE_INVALID_ROWS';
  end if;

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

commit;
