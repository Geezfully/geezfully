-- 5×5 rates given as GROSS amounts (act model of 12.2026), valid from 01.12.2026; net = gross × 0.85, stored exactly:
--   captain 435 / 350, player and reserve 375 / 295, referee 140 per game, sports operator 100 per game (captain 120).
-- New: the operator of each 5×5 game (sheet "Судьи", column Оператор).
-- Every 5×5 pay row is recalculated, locked weeks included. Old amounts: backup schema.

create schema if not exists backup;
revoke all on schema backup from public, anon, authenticated;
create table if not exists backup.tarife_plata_20261229 as select * from public.tarife_plata;
create table if not exists backup.app_config_20261229 as select * from public.app_config where key in ('tarif_arbitri', 'tarif_operator');
create table if not exists backup.meci_arbitri_20261229 as select * from public.meci_arbitri;
create table if not exists backup.plati_meci_20261229 as
  select mj.id, mj.meci_id, mj.echipa_id, mj.participant_id, mj.rol, mj.a_intrat, mj.suma_net, mj.retinere, mj.suma_bruta
  from public.meci_jucatori mj join public.meciuri m on m.id = mj.meci_id where m.data >= '2026-12-01';

create table public.meci_operatori (
  id uuid primary key default gen_random_uuid(),
  meci_id uuid not null unique references public.meciuri(id) on delete cascade,
  participant_id uuid not null references public.participanti(id) on delete restrict,
  created_at timestamptz not null default now()
);
create index meci_operatori_participant_idx on public.meci_operatori (participant_id);
grant select, insert, update, delete on table public.meci_operatori to authenticated;
grant all on table public.meci_operatori to service_role;
alter table public.meci_operatori enable row level security;
create policy "meci_operatori: citire" on public.meci_operatori for select to authenticated using ((select public.is_administrator()));
create policy "meci_operatori: scriere admin" on public.meci_operatori for all to authenticated
  using ((select public.is_full_admin())) with check ((select public.is_full_admin()));
create trigger trg_asistent_doar_citire before insert or update or delete or truncate on public.meci_operatori
  for each statement execute function public.blocheaza_scriere_asistent();

insert into public.tarife_plata (valabil_de_la, rol, situatie, net, retinere_pct, observatie) values
  ('2026-12-01', 'căpitan', 'victorie',   369.75, 15, '5×5 — brut 435'),
  ('2026-12-01', 'căpitan', 'înfrângere', 297.50, 15, '5×5 — brut 350'),
  ('2026-12-01', 'jucător', 'victorie',   318.75, 15, '5×5 — brut 375'),
  ('2026-12-01', 'jucător', 'înfrângere', 250.75, 15, '5×5 — brut 295'),
  ('2026-12-01', 'rezervă', 'victorie',   318.75, 15, '5×5 — rezerva ca jucătorul, brut 375'),
  ('2026-12-01', 'rezervă', 'înfrângere', 250.75, 15, '5×5 — rezerva ca jucătorul, brut 295')
on conflict (valabil_de_la, rol, situatie) do update set net = excluded.net, retinere_pct = excluded.retinere_pct, observatie = excluded.observatie;
update public.app_config set value = (value::jsonb || '{"meci":119,"meciDeLa":"2026-12-01"}'::jsonb)::text, updated_at = now() where key = 'tarif_arbitri';
insert into public.app_config (key, value) values ('tarif_operator', '{"jucator":85,"capitan":102,"deLa":"2026-12-01"}')
on conflict (key) do update set value = excluded.value, updated_at = now();

alter table public.meci_jucatori disable trigger trg_saptamana_blocata;
update public.meci_jucatori mj set rol = mj.rol          -- the pay trigger recomputes net / withholding / gross
  from public.meciuri m where m.id = mj.meci_id and m.data >= '2026-12-01';
alter table public.meci_jucatori enable trigger trg_saptamana_blocata;

insert into public.jurnal (administrator_id, actiune) values (null,
  'Tarife 5×5 noi de la 01.12.2026 (brut): căpitan 435 / 350, jucător și rezervă 375 / 295, arbitru 140, operator sportiv 100 (căpitan 120). Plățile meciurilor de la 01.12 au fost recalculate, inclusiv săptămânile blocate.');
