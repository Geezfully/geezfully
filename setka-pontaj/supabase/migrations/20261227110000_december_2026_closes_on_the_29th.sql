-- Applied to setka-pontaj (ufkeqoeyrhwvvvtiopyt) on 2026-12-28, together with the
-- matching businessPeriod() change in index.html.
--
-- The players are paid on 30 Dec 2026, before New Year, so December 2026 closes
-- on the 29th and 30 Dec - 31 Jan all bill as January 2027. Everything else
-- (Setka sync, ATTP deductions, rating capture, category proposals, profile
-- changes) already goes through business_period(), so only the boundary moves.
-- The exception expires on its own on 1 February.
create or replace function public.business_period(p_date date)
returns date
language sql
immutable
as $function$
  select case
    when p_date is null then null
    when p_date >= date '2026-08-28' and p_date <= date '2026-09-30' then date '2026-09-01'
    when p_date >= date '2026-12-30' and p_date <= date '2027-01-31' then date '2027-01-01'
    else date_trunc('month', p_date)::date
  end;
$function$;

-- December is locked by hand on the 30th, after arbitraj is entered, so the
-- 30 Dec 11:00 Moldova job must not lock it. Live definition edited in place;
-- aborts unless the target lines appear exactly once.
do $$
declare
  v_def text := pg_get_functiondef('public.category_reclass_cron_tick()'::regprocedure);
  v_old text := '(date ''2026-09-01'', date ''2026-10-01'', date ''2026-11-01'') then
    -- September, October and November 2026: locked by hand';
  v_new text := '(date ''2026-09-01'', date ''2026-10-01'', date ''2026-11-01'', date ''2026-12-01'') then
    -- September to December 2026: locked by hand';
begin
  if (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'manual-lock list not found exactly once';
  end if;
  execute replace(v_def, v_old, v_new);
end;
$$;
