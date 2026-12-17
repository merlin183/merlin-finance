begin;

create index finance_incentive_revisions_owner_period_version_idx
  on private.finance_incentive_revisions (owner_id, period_id, version);

create function private.finance_incentive_history(
  p_period_id text,
  p_before_version integer,
  p_limit integer
)
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
declare
  scope_owner uuid;
  current_book private.finance_incentive_books;
  target_period jsonb;
  result jsonb;
begin
  if auth.uid() is null then
    raise exception 'INCENTIVE_ACCESS_REQUIRED';
  end if;
  scope_owner := private.finance_incentive_owner();
  if scope_owner is null then
    raise exception 'INCENTIVE_ACCESS_REQUIRED';
  end if;
  if p_period_id is null or length(p_period_id) not between 1 and 80
     or btrim(p_period_id) <> p_period_id
     or p_limit is null or p_limit not between 1 and 25
     or (p_before_version is not null and p_before_version < 2) then
    raise exception 'INCENTIVE_INVALID_ROWS';
  end if;

  select *
    into strict current_book
    from private.finance_incentive_books
   where owner_id = scope_owner;

  select p.item
    into strict target_period
    from jsonb_array_elements(current_book.periods) as p(item)
   where p.item->>'id' = p_period_id;

  -- Stored versions identify the state before each save. The API uses the
  -- resulting book version and an exclusive cursor on that version.
  with page as materialized (
    select r.version, r.saved_at, r.previous_rows
      from private.finance_incentive_revisions r
     where r.owner_id = scope_owner
       and r.period_id = p_period_id
       and r.version < least(current_book.version, coalesce(p_before_version - 1, current_book.version))
     order by r.version desc
     limit p_limit + 1
  ),
  visible_page as (
    select version, saved_at, previous_rows
      from page
     order by version desc
     limit p_limit
  )
  select jsonb_build_object(
    'version', current_book.version,
    'period', target_period,
    'revisions', coalesce(
      jsonb_agg(
        jsonb_build_object(
          'version', r.version + 1,
          'savedAt', r.saved_at,
          'beforeRows', r.previous_rows,
          'afterRows', coalesce(next_entry.previous_rows, target_period->'rows')
        )
        order by r.version desc
      ),
      '[]'::jsonb
    ),
    'nextBeforeVersion', case when (select count(*) from page) > p_limit then min(r.version) + 1 end
  )
    into result
    from visible_page r
    -- The next save for this period captured the earlier save's result,
    -- even when other periods were edited between the two saves.
    left join lateral (
      select later.previous_rows
        from private.finance_incentive_revisions later
       where later.owner_id = scope_owner
         and later.period_id = p_period_id
         and later.version > r.version
         and later.version < current_book.version
       order by later.version
       limit 1
    ) next_entry on true;
  return result;
exception
  when no_data_found or too_many_rows then
    raise exception 'INCENTIVE_INVALID_ROWS';
end;
$$;

create function public.fd_incentive_settlement_history(
  p_period_id text,
  p_before_version integer default null,
  p_limit integer default 20
)
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select private.finance_incentive_history(p_period_id, p_before_version, p_limit)
$$;

revoke all on function private.finance_incentive_history(text, integer, integer),
  public.fd_incentive_settlement_history(text, integer, integer) from public, anon, authenticated;
grant execute on function private.finance_incentive_history(text, integer, integer),
  public.fd_incentive_settlement_history(text, integer, integer) to authenticated;

commit;
