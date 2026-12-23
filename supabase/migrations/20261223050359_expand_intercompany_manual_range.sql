-- The sheet parser bounds manual rows by the next section heading.
-- Keep the RPC's common 2..10000 guard, lease, RLS, and identity checks.
do $migration$
declare
  target regprocedure := 'public.fd_apply_intercompany_sheet_sync(uuid,integer,text,text,jsonb,jsonb)'::regprocedure;
  definition text := pg_get_functiondef(target);
  old_guard text := $old$(row->>'source_row')::integer not between 48 and 70$old$;
  new_guard text := $new$(row->>'source_row')::integer < 48$new$;
begin
  if strpos(definition, $guard$(row->>'source_row')::integer not between 2 and 10000$guard$) = 0
     or array_length(string_to_array(definition,old_guard),1) is distinct from 2 then
    raise exception 'Unexpected intercompany source row validation';
  end if;
  execute replace(definition,old_guard,new_guard);
end
$migration$;
