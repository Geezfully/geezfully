-- 5×5 from 01.12.2026. The register gets seasons: 3×3 (19.09–30.11.2026) stays as history, untouched, and everything
-- from 01.12.2026 belongs to the 5×5 season. Teams belong to a season (five 5×5 teams reuse 3×3 names, so they are new
-- rows); players stay one person across seasons; a match belongs to the season of its teams.
-- New in 5×5: 6 players per side (5 + a sub), quarters and up to three overtimes, games marked TEST / CANCELLED /
-- UPCOMING in the sheet, two referees per game paid per game, new player rates. Match numbers restart at 1 in the
-- 5×5 sheet, so they are unique per season instead of overall.

-- ── seasons ──
create table public.sezoane (
  id uuid primary key default gen_random_uuid(),
  cod text not null unique,                          -- '3x3-2026', '5x5-2026'
  nume text not null,
  format text not null check (format in ('3x3', '5x5')),
  de_la date not null,
  pana_la date,                                      -- null = the current season
  jucatori_lot smallint not null check (jucatori_lot between 3 and 12),
  created_at timestamptz not null default now(),
  check (pana_la is null or pana_la >= de_la)
);
comment on table public.sezoane is 'Seasons of the register; a match date belongs to the season whose de_la..pana_la holds it';
insert into public.sezoane (cod, nume, format, de_la, pana_la, jucatori_lot) values
  ('3x3-2026', '3×3 · septembrie–noiembrie 2026', '3x3', '2026-09-19', '2026-11-30', 4),
  ('5x5-2026', '5×5 · din decembrie 2026', '5x5', '2026-12-01', null, 6);

grant select, insert, update, delete on table public.sezoane to authenticated;
grant all on table public.sezoane to service_role;
alter table public.sezoane enable row level security;
create policy "sezoane: citire" on public.sezoane for select to authenticated using ((select public.is_administrator()));
create policy "sezoane: scriere admin" on public.sezoane for all to authenticated
  using ((select public.is_full_admin())) with check ((select public.is_full_admin()));
create trigger trg_asistent_doar_citire before insert or update or delete or truncate on public.sezoane
  for each statement execute function public.blocheaza_scriere_asistent();

-- the backfill below only adds season/status to existing rows (no score or pay changes); the locked-week guard
-- would refuse it for the paid November weeks, so it is off for these two statements only
alter table public.meciuri disable trigger trg_saptamana_blocata;

-- ── teams per season ──
alter table public.echipe add column sezon_id uuid references public.sezoane(id) on delete restrict;
update public.echipe set sezon_id = (select id from public.sezoane where cod = '3x3-2026');
alter table public.echipe alter column sezon_id set not null;
alter table public.echipe drop constraint echipe_nume_key;
create unique index echipe_sezon_nume_key on public.echipe (sezon_id, lower(nume));
create index echipe_sezon_idx on public.echipe (sezon_id);

-- ── matches: season, status, quarters ──
alter table public.meciuri add column sezon_id uuid references public.sezoane(id) on delete restrict;
update public.meciuri set sezon_id = (select id from public.sezoane where cod = '3x3-2026');
alter table public.meciuri alter column sezon_id set not null;
-- jucat = counts and is paid; test = paid but not in statistics (owner, 20.12); anulat = shown, never paid; programat = not played yet
alter table public.meciuri add column status text not null default 'jucat' check (status in ('jucat', 'test', 'anulat', 'programat'));
update public.meciuri set status = case when scor_a is null or scor_b is null then 'programat' else 'jucat' end;
alter table public.meciuri enable trigger trg_saptamana_blocata;
-- 5×5 score detail: {"sferturi": [[a,b],[a,b],[a,b],[a,b]], "prelungiri": [[a,b], …]}; the totals stay in scor_a / scor_b
alter table public.meciuri add column scor_detalii jsonb;
alter table public.meciuri drop constraint meciuri_nr_key;
create unique index meciuri_sezon_nr_key on public.meciuri (sezon_id, nr);
create index meciuri_sezon_idx on public.meciuri (sezon_id, data);

-- a match takes the season of its teams, and both teams must be of the same season
create or replace function public.meci_sezon() returns trigger language plpgsql set search_path = public as $$
declare v_a uuid; v_b uuid;
begin
  select sezon_id into v_a from public.echipe where id = new.echipa_a_id;
  select sezon_id into v_b from public.echipe where id = new.echipa_b_id;
  if v_a is distinct from v_b then raise exception 'Echipele unui meci trebuie să fie din același sezon'; end if;
  new.sezon_id := v_a;
  return new;
end; $$;
create trigger trg_meci_sezon before insert or update of echipa_a_id, echipa_b_id on public.meciuri
  for each row execute function public.meci_sezon();

-- a score typed by hand makes an upcoming game played, and removing it makes it upcoming again
-- (test and cancelled games keep their status: only the 5×5 sheet or an admin changes those)
create or replace function public.meci_status_din_scor() returns trigger language plpgsql set search_path = public as $$
begin
  if new.status = 'programat' and new.scor_a is not null and new.scor_b is not null
     and (tg_op = 'INSERT' or old.status is not distinct from new.status) then new.status := 'jucat'; end if;
  if new.status = 'jucat' and (new.scor_a is null or new.scor_b is null) then new.status := 'programat'; end if;
  return new;
end; $$;
create trigger trg_meci_status before insert or update of scor_a, scor_b, status on public.meciuri
  for each row execute function public.meci_status_din_scor();

-- ── line-ups: 6 per side, a sub who did not come on ──
alter table public.meci_jucatori add column a_intrat boolean not null default true;   -- false = the sub stayed on the bench
alter table public.meci_jucatori add column nr_tricou text;
alter table public.participanti drop constraint participanti_nr_echipa_check;
alter table public.participanti add constraint participanti_nr_echipa_check check (nr_echipa is null or nr_echipa between 1 and 6);

-- pay for played and TEST games; cancelled and upcoming games pay nothing
create or replace function public.calculeaza_plata_meci_jucator()
 returns trigger language plpgsql security definer set search_path to 'public'
as $function$
declare v_m record; v_scor_echipa int; v_scor_adv int; v_sit text; v_t record;
begin
  select * into v_m from public.meciuri where id = new.meci_id;
  if new.echipa_id = v_m.echipa_a_id then v_scor_echipa := v_m.scor_a; v_scor_adv := v_m.scor_b;
  elsif new.echipa_id = v_m.echipa_b_id then v_scor_echipa := v_m.scor_b; v_scor_adv := v_m.scor_a;
  else raise exception 'Echipa jucătorului nu participă la acest meci';
  end if;
  if v_scor_echipa is null or v_scor_adv is null or v_m.status not in ('jucat', 'test') then
    new.suma_net := null; new.retinere := null; new.suma_bruta := null;
    return new;
  end if;
  v_sit := case when v_scor_echipa > v_scor_adv then 'victorie' else 'înfrângere' end;
  select net, retinere_pct into v_t from public.tarife_plata
   where rol = new.rol and situatie = v_sit and valabil_de_la <= v_m.data
   order by valabil_de_la desc limit 1;
  if not found then
    new.suma_net := null; new.retinere := null; new.suma_bruta := null;
    return new;
  end if;
  new.suma_net := v_t.net;
  new.suma_bruta := round(v_t.net / (1 - v_t.retinere_pct / 100), 2);
  new.retinere := new.suma_bruta - v_t.net;
  return new;
end; $function$;
drop trigger if exists trg_meci_plati on public.meciuri;
create trigger trg_meci_plati after update of scor_a, scor_b, data, echipa_a_id, echipa_b_id, status on public.meciuri
  for each row execute function public.recalculeaza_plati_la_schimbare_meci();

-- 5×5 rates, net (what the person keeps), from 01.12.2026: win 320, loss 250, captain +50.
-- The sub is paid like a player until the owners decide otherwise.
insert into public.tarife_plata (valabil_de_la, rol, situatie, net, retinere_pct) values
  ('2026-12-01', 'căpitan', 'victorie', 370, 15), ('2026-12-01', 'căpitan', 'înfrângere', 300, 15),
  ('2026-12-01', 'jucător', 'victorie', 320, 15), ('2026-12-01', 'jucător', 'înfrângere', 250, 15),
  ('2026-12-01', 'rezervă', 'victorie', 320, 15), ('2026-12-01', 'rezervă', 'înfrângere', 250, 15)
on conflict (valabil_de_la, rol, situatie) do update set net = excluded.net, retinere_pct = excluded.retinere_pct;

-- ── two referees per 5×5 game, paid per game ──
create table public.meci_arbitri (
  id uuid primary key default gen_random_uuid(),
  meci_id uuid not null references public.meciuri(id) on delete cascade,
  arbitru_id uuid not null references public.arbitri(id) on delete restrict,
  pozitie smallint not null check (pozitie in (1, 2)),
  created_at timestamptz not null default now(),
  unique (meci_id, pozitie),
  unique (meci_id, arbitru_id)
);
create index meci_arbitri_arbitru_idx on public.meci_arbitri (arbitru_id);
grant select, insert, update, delete on table public.meci_arbitri to authenticated;
grant all on table public.meci_arbitri to service_role;
alter table public.meci_arbitri enable row level security;
create policy "meci_arbitri: citire" on public.meci_arbitri for select to authenticated using ((select public.is_administrator()));
create policy "meci_arbitri: scriere admin" on public.meci_arbitri for all to authenticated
  using ((select public.is_full_admin())) with check ((select public.is_full_admin()));
create trigger trg_asistent_doar_citire before insert or update or delete or truncate on public.meci_arbitri
  for each statement execute function public.blocheaza_scriere_asistent();

-- referees: 120 net per game from 01.12.2026 (tournaments stay for 3×3 months); daily administrator 1200 per day;
-- team managers 8 EUR per game of their team, converted at curs_eur
-- app_config.value is text holding JSON: merge as jsonb, store back as text
update public.app_config set value = (value::jsonb || '{"meci":120,"meciDeLa":"2026-12-01"}'::jsonb)::text, updated_at = now() where key = 'tarif_arbitri';
insert into public.app_config (key, value) values
  ('tarif_administrator', '{"zi":1200,"deLa":"2026-12-01"}'),
  ('tarif_manager', '{"eurMeci":8,"cursEur":null,"deLa":"2026-12-01"}')
on conflict (key) do nothing;

-- ── the 5×5 Google Sheet: its own link and key, next to the 3×3 one ──
create table public.tabel5_config (
  id boolean primary key default true check (id),
  url text,
  cheie text,
  activ boolean not null default false,
  actualizat_la timestamptz
);
insert into public.tabel5_config (id) values (true) on conflict do nothing;
-- link + key of the 5×5 sheet's script (same checks as seteaza_tabel_config for the 3×3 sheet)
create or replace function public.seteaza_tabel5_config(p_url text, p_cheie_noua boolean default false)
returns text language plpgsql security definer set search_path=public, extensions as $$
declare v_cheie text;
begin
  if not public.is_full_admin() then raise exception 'Doar administratorii pot configura sincronizarea'; end if;
  if p_url is not null and p_url !~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$' then
    raise exception 'Adresa trebuie să fie linkul aplicației web Apps Script (https://script.google.com/macros/s/…/exec)';
  end if;
  if p_url is not null and p_url = (select url from public.tabel_config where id = true) then
    raise exception 'Acesta este linkul tabelului 3×3: pentru 5×5 instalați scriptul în tabelul 5×5';
  end if;
  if p_cheie_noua then v_cheie := encode(extensions.gen_random_bytes(24), 'hex'); end if;
  update public.tabel5_config set url = coalesce(p_url, url), cheie = coalesce(v_cheie, cheie),
         activ = coalesce(p_url, url) is not null and coalesce(v_cheie, cheie) is not null, actualizat_la = now()
   where id = true;
  insert into public.jurnal (administrator_id, actiune) values (auth.uid(), 'A actualizat legătura cu tabelul Google 5×5');
  return (select cheie from public.tabel5_config where id = true);
end; $$;
revoke execute on function public.seteaza_tabel5_config(text, boolean) from public, anon;
grant execute on function public.seteaza_tabel5_config(text, boolean) to authenticated;

alter table public.sync_rezultate drop constraint if exists sync_rezultate_sursa_check;
alter table public.sync_rezultate add constraint sync_rezultate_sursa_check check (sursa in ('site', 'tabel', 'tabel5'));
grant select, update on table public.tabel5_config to authenticated;
grant all on table public.tabel5_config to service_role;
alter table public.tabel5_config enable row level security;
create policy "tabel5_config: citire admin" on public.tabel5_config for select to authenticated using ((select public.is_full_admin()));
create policy "tabel5_config: scriere admin" on public.tabel5_config for update to authenticated
  using ((select public.is_full_admin())) with check ((select public.is_full_admin()));

-- ── statistics count only played games (TEST games are paid but stay out of the statistics; cancelled never count) ──
create or replace function public.statistici_echipe(p_de_la date default null, p_pana_la date default null)
 returns table(echipa_id uuid, meciuri integer, victorii integer, infrangeri integer, win_rate numeric, puncte_marcate integer, puncte_primite integer, diferenta_pe_meci numeric)
 language sql stable set search_path to 'public'
as $function$
  with r as (
    select m.echipa_a_id echipa_id, m.scor_a pf, m.scor_b pa from public.meciuri m
     where m.scor_a is not null and m.scor_b is not null and m.status = 'jucat'
       and (p_de_la is null or m.data >= p_de_la) and (p_pana_la is null or m.data <= p_pana_la)
    union all
    select m.echipa_b_id, m.scor_b, m.scor_a from public.meciuri m
     where m.scor_a is not null and m.scor_b is not null and m.status = 'jucat'
       and (p_de_la is null or m.data >= p_de_la) and (p_pana_la is null or m.data <= p_pana_la)
  )
  select echipa_id, count(*)::int, count(*) filter (where pf > pa)::int, count(*) filter (where pf < pa)::int,
         round(count(*) filter (where pf > pa)::numeric / nullif(count(*),0), 4),
         sum(pf)::int, sum(pa)::int, round(avg(pf - pa)::numeric, 1)
    from r group by echipa_id;
$function$;

create or replace function public.statistici_jucatori(p_de_la date default null, p_pana_la date default null)
 returns table(participant_id uuid, meciuri integer, victorii integer, infrangeri integer, win_rate numeric, plus_minus numeric, meciuri_capitan integer, victorii_capitan integer, meciuri_rezerva integer, total_net numeric, total_retinere numeric, total_brut numeric, echipe text)
 language sql stable set search_path to 'public'
as $function$
  with r as (
    select mj.participant_id, mj.rol, mj.suma_net, mj.retinere, mj.suma_bruta, e.nume echipa,
           case when mj.echipa_id = m.echipa_a_id then m.scor_a - m.scor_b else m.scor_b - m.scor_a end diff
      from public.meci_jucatori mj
      join public.meciuri m on m.id = mj.meci_id
      join public.echipe e on e.id = mj.echipa_id
     where m.scor_a is not null and m.scor_b is not null and m.status = 'jucat'
       and (p_de_la is null or m.data >= p_de_la) and (p_pana_la is null or m.data <= p_pana_la)
  )
  select participant_id, count(*)::int, count(*) filter (where diff > 0)::int, count(*) filter (where diff < 0)::int,
         round(count(*) filter (where diff > 0)::numeric / nullif(count(*),0), 4),
         round(avg(diff)::numeric, 1),
         count(*) filter (where rol='căpitan')::int, count(*) filter (where rol='căpitan' and diff > 0)::int,
         count(*) filter (where rol='rezervă')::int,
         coalesce(sum(suma_net),0), coalesce(sum(retinere),0), coalesce(sum(suma_bruta),0),
         string_agg(distinct echipa, ', ')
    from r group by participant_id;
$function$;

-- day check: a 3×3 day expects 24 games; a 5×5 day expects the games scheduled for it (cancelled ones excluded),
-- and a 5×5 day without games (weekends) expects none
create or replace function public.verificare_zile(p_de date default null, p_pana date default null)
 returns table(data date, meciuri integer, cu_rezultat integer, loturi_goale integer, asteptate integer, meciuri_dublate integer, jucatori_dubli integer)
 language sql stable security definer set search_path to 'public'
as $function$
  with lim as (
    select coalesce(p_de, (select min(m.data) from public.meciuri m)) as de,
           coalesce(p_pana, ((now() at time zone 'Europe/Chisinau') - interval '6 hours')::date - 1) as pana
  ),
  zile as (
    select d::date as zi from lim, generate_series(lim.de, lim.pana, interval '1 day') d
    where public.is_administrator()
  ),
  laturi as (
    select m.id, m.data, s.echipa_id, m.status,
           (m.scor_a is not null and m.scor_b is not null and m.scor_a <> m.scor_b) as cu_rezultat,
           (select count(*) from public.meci_jucatori j where j.meci_id = m.id and j.echipa_id = s.echipa_id) as jucatori
      from lim, public.meciuri m
      cross join lateral (values (m.echipa_a_id), (m.echipa_b_id)) s(echipa_id)
     where m.data between lim.de and lim.pana
  ),
  dubluri as (
    select m.data, count(*) - count(distinct (m.ora, least(m.echipa_a_id::text, m.echipa_b_id::text), greatest(m.echipa_a_id::text, m.echipa_b_id::text))) as n
      from lim, public.meciuri m where m.data between lim.de and lim.pana and m.status <> 'anulat' group by m.data
  ),
  jucatori as (
    select x.data, count(*) as n from (
      select m.data, m.ora, j.participant_id from lim, public.meci_jucatori j join public.meciuri m on m.id = j.meci_id
       where m.data between lim.de and lim.pana and m.status <> 'anulat' group by m.data, m.ora, j.participant_id having count(*) > 1) x
     group by x.data
  )
  select z.zi,
         count(distinct l.id) filter (where l.status <> 'anulat')::int,
         count(distinct l.id) filter (where l.cu_rezultat)::int,
         count(*) filter (where l.cu_rezultat and l.jucatori = 0)::int,
         -- 3×3 days expect 24 games, but only up to the last 3×3 game day (late November had no games: not a gap)
         case when z.zi < (select de_la from public.sezoane where cod = '5x5-2026')
                   and z.zi <= (select max(m.data) from public.meciuri m join public.sezoane s on s.id = m.sezon_id where s.cod = '3x3-2026') then 24
              else (count(distinct l.id) filter (where l.status <> 'anulat'))::int end,
         coalesce(max(d.n), 0)::int,
         coalesce(max(jj.n), 0)::int
    from zile z left join laturi l on l.data = z.zi
    left join dubluri d on d.data = z.zi
    left join jucatori jj on jj.data = z.zi
   group by z.zi
   order by z.zi;
$function$;

-- a match deleted by hand is remembered per season: 3×3 keeps "nr:<n>", 5×5 numbers start again at 1 so they get "nr5:<n>"
create or replace function public.memoreaza_meci_sters() returns trigger language plpgsql security definer set search_path=public as $$
declare v_cod text;
begin
  if coalesce(auth.role(), '') = 'service_role' then return old; end if;   -- deletions made by a sync are not "manual"
  select cod into v_cod from public.sezoane where id = old.sezon_id;
  if old.nr is not null then
    insert into public.meciuri_sterse (cheie, sters_de) values (case when v_cod = '5x5-2026' then 'nr5:' else 'nr:' end || old.nr, auth.uid()) on conflict (cheie) do nothing;
  end if;
  if old.id_extern is not null then
    insert into public.meciuri_sterse (cheie, sters_de) values ('site:' || old.id_extern, auth.uid()) on conflict (cheie) do nothing;
  end if;
  return old;
end; $$;
revoke execute on function public.memoreaza_meci_sters() from public, anon, authenticated;

-- a new player created from a sheet name joins that name's team in the current season (team names repeat across seasons)
create or replace function public.rezolva_jucator_tabel(p_cheie text, p_participant_id uuid, p_nume text default null, p_prenume text default null)
returns uuid language plpgsql security definer set search_path=public as $$
declare v_row public.tabel_jucatori; v_pid uuid; v_echipa uuid;
begin
  if not public.is_full_admin() then raise exception 'Doar administratorii pot confirma jucătorii din tabel'; end if;
  select * into v_row from public.tabel_jucatori where cheie = p_cheie for update;
  if not found then raise exception 'Numele nu mai există în lista tabelului'; end if;
  if p_participant_id is not null then
    v_pid := p_participant_id;
    update public.tabel_jucatori set participant_id = v_pid, status = 'confirmat', rezolvat_de = auth.uid(), rezolvat_la = now() where cheie = p_cheie;
    insert into public.jurnal (administrator_id, actiune)
    select auth.uid(), 'A legat numele din tabel „' || v_row.nume || '” de jucătorul ' || p.nume || ' ' || p.prenume from public.participanti p where p.id = v_pid;
  else
    if coalesce(trim(p_nume), '') = '' or coalesce(trim(p_prenume), '') = '' then raise exception 'Completați numele și prenumele jucătorului nou'; end if;
    select e.id into v_echipa from public.echipe e join public.sezoane s on s.id = e.sezon_id
     where lower(e.nume) = lower(v_row.echipa) order by s.de_la desc limit 1;
    insert into public.participanti (nume, prenume, echipa_id, echipa_sync, rating, rating_sync, rol_echipa, statut, creat_din_tabel)
    values (trim(p_nume), trim(p_prenume), v_echipa, v_echipa, v_row.rating, v_row.rating, 'jucător', 'activ', true)
    returning id into v_pid;
    update public.tabel_jucatori set participant_id = v_pid, status = 'nou', rezolvat_de = auth.uid(), rezolvat_la = now() where cheie = p_cheie;
    insert into public.jurnal (administrator_id, actiune)
    values (auth.uid(), 'A creat jucătorul ' || trim(p_nume) || ' ' || trim(p_prenume) || ' din tabel (numele „' || v_row.nume || '”)');
  end if;
  return v_pid;
end; $$;

insert into public.jurnal (administrator_id, actiune) values (null,
  'Sezoane: 3×3 (19.09–30.11.2026) rămâne istoric; din 01.12.2026 sezonul 5×5 — echipe noi, 6 jucători pe echipă, sferturi, 2 arbitri pe meci, tarife noi (victorie 320, înfrângere 250, căpitan +50 net).');
