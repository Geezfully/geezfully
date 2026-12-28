-- Applied to setka-pontaj (ufkeqoeyrhwvvvtiopyt) on 2026-12-28.
--
-- Lets a player be taken off the lists from a given month on. `active = false`
-- hides someone in every month, including the ones already paid; this keeps
-- their earlier months exactly as they were. Nothing is deleted.
-- Undo for one player: update referees set inactive_from = null where id = ...;
alter table public.referees add column inactive_from date
  constraint referees_inactive_from_first_of_month check (extract(day from inactive_from) = 1);
comment on column public.referees.inactive_from is
  'First pay month (day 1) in which this player is no longer listed. Null = still playing. Earlier months are unaffected.';

do $$
declare
  n integer;
begin
  update public.referees r set inactive_from = date '2026-12-01'
    from (values
      ('3a4808d3-5560-4f7c-9cc9-7fb6de0c8753'::uuid, 'Braghiș'),
      ('50c7356c-ca6a-498d-b716-4418cf0ef33a', 'Cioclea'),
      ('631e8201-bea4-4516-992e-c168558d206f', 'Condratiuc'),
      ('6649a0c7-d025-4d3e-b983-bb5c6385e9a4', 'Glavcev'),
      ('89ac414c-197a-48d8-807e-9a893551854b', 'Leahovici'),
      ('3be9f8f5-59ad-4149-85c8-1c7068c513b0', 'Mutu')) v(id, last_name)
   where r.id = v.id and r.last_name = v.last_name;
  get diagnostics n = row_count;
  if n <> 6 then raise exception 'expected 6 players, matched %', n; end if;
end $$;
