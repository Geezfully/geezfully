-- Applied to setka-pontaj (ufkeqoeyrhwvvvtiopyt) on 2026-12-28.
--
-- From December 2026 refereeing is paid per Day / Evening / Night instead of
-- zi / noapte, at new rates. Earlier months keep their two shifts and the rates
-- they were paid at, so a rate now belongs to the month it starts in.
alter table public.studio_entries  add column arbitraj_evening integer not null default 0;
alter table public.monthly_entries add column arbitraj_evening integer not null default 0;

create table public.arbitraj_rates (
  effective_from   date primary key check (extract(day from effective_from) = 1),
  arbitraj_day     numeric not null,
  arbitraj_evening numeric not null default 0,   -- 0 = the month has only zi / noapte
  arbitraj_night   numeric not null
);
comment on table public.arbitraj_rates is
  'Refereeing pay per shift with the 15% already added, from the month in effective_from until the next row.';

insert into public.arbitraj_rates (effective_from, arbitraj_day, arbitraj_evening, arbitraj_night)
select date '2026-01-01', arbitraj_day, 0, arbitraj_night from public.global_rates where id = 1
union all
-- Agreed as 250 / 280 / 345 lei plus 15%: 287.50 / 322 / 396.75.
select date '2026-12-01', 250 * 1.15, 280 * 1.15, 345 * 1.15;

alter table public.arbitraj_rates enable row level security;
revoke all on public.arbitraj_rates from anon, authenticated;
grant select on public.arbitraj_rates to authenticated;
grant select, insert, update, delete on public.arbitraj_rates to service_role;
create policy arbitraj_rates_approved_read on public.arbitraj_rates
  for select to authenticated using (is_approved());

-- MEXICO + RIO are summed into the monthly row: add the new shift. Refereeing is
-- also typed straight into the main table, so it is now taken from the studios
-- only when a studio's refereeing itself changed; accepting a Setka result used to
-- overwrite a typed value with the studios' 0.
create or replace function public.sync_monthly_entry_from_studios()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  rid uuid := coalesce(new.referee_id, old.referee_id);
  p date := coalesce(new.period, old.period);
  arbitraj_changed boolean :=
    (coalesce(old.arbitraj_day, 0), coalesce(old.arbitraj_evening, 0), coalesce(old.arbitraj_night, 0))
    is distinct from
    (coalesce(new.arbitraj_day, 0), coalesce(new.arbitraj_evening, 0), coalesce(new.arbitraj_night, 0));
begin
  insert into monthly_entries (referee_id, period)
  values (rid, p) on conflict (referee_id, period) do nothing;

  update monthly_entries me set
    tournament_day = x.tournament_day, tournament_night = x.tournament_night,
    matches_day = x.matches_day, matches_night = x.matches_night,
    place1_day = x.place1_day, place1_night = x.place1_night,
    place3_day = x.place3_day, place3_night = x.place3_night,
    arbitraj_day = case when arbitraj_changed then x.arbitraj_day else me.arbitraj_day end,
    arbitraj_evening = case when arbitraj_changed then x.arbitraj_evening else me.arbitraj_evening end,
    arbitraj_night = case when arbitraj_changed then x.arbitraj_night else me.arbitraj_night end
  from (select
    coalesce(sum(tournament_day), 0) tournament_day, coalesce(sum(tournament_night), 0) tournament_night,
    coalesce(sum(matches_day), 0) matches_day, coalesce(sum(matches_night), 0) matches_night,
    coalesce(sum(place1_day), 0) place1_day, coalesce(sum(place1_night), 0) place1_night,
    coalesce(sum(place3_day), 0) place3_day, coalesce(sum(place3_night), 0) place3_night,
    coalesce(sum(arbitraj_day), 0) arbitraj_day, coalesce(sum(arbitraj_evening), 0) arbitraj_evening,
    coalesce(sum(arbitraj_night), 0) arbitraj_night
    from studio_entries where referee_id = rid and period = p) x
  where me.referee_id = rid and me.period = p;
  return coalesce(new, old);
end;
$function$;

create or replace view public.entry_totals with (security_invoker = true) as
select me.id,
    me.referee_id,
    me.period,
    me.last_name,
    me.first_name,
    me.category,
    (me.tournament_day * coalesce(rc.tournament_day, 0)
      + me.tournament_night * coalesce(rc.tournament_night, 0)
      + me.matches_day * coalesce(rc.matches_day, 0)
      + me.matches_night * coalesce(rc.matches_night, 0)
      + me.place1_day * coalesce(rc.place1_day, 0)
      + me.place1_night * coalesce(rc.place1_night, 0)
      + me.place3_day * coalesce(rc.place3_day, 0)
      + me.place3_night * coalesce(rc.place3_night, 0)
      + me.arbitraj_day * coalesce(ar.arbitraj_day, 0)
      + me.arbitraj_evening * coalesce(ar.arbitraj_evening, 0)
      + me.arbitraj_night * coalesce(ar.arbitraj_night, 0)
      - me.alte_compensari)::numeric(12,2) as total_fee,
    coalesce(ib.bonus_total, 0)::numeric(12,2) as bonus_total,
    gr.tax_rate
   from public.monthly_entries me
     join public.referees r on r.id = me.referee_id
     left join public.rate_categories rc on rc.category = me.category
     cross join public.global_rates gr
     left join lateral (
       select a.* from public.arbitraj_rates a
        where a.effective_from <= me.period
        order by a.effective_from desc limit 1) ar on true
     left join (
       select referee_id, period, sum(amount) as bonus_total
         from public.international_bonuses group by referee_id, period) ib
       on ib.referee_id = me.referee_id and ib.period = me.period;

comment on column public.global_rates.arbitraj_day is 'Unused since December 2026: see arbitraj_rates.';
comment on column public.global_rates.arbitraj_night is 'Unused since December 2026: see arbitraj_rates.';
