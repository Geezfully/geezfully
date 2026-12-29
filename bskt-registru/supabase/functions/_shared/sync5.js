// BSKT Registru — 5×5 sheet sync (from 01.12.2026). Shared by the sheet5-sync edge function and the app's local
// test mode: `db` is a supabase-js client (or the test mode's in-browser stand-in), `sheet` is what the 5×5 sheet's
// Apps Script returns (supabase/apps-script/bskt-registru-sync-5x5.gs).
//
// Rules (as for 3×3, see sheet-sync):
// - the sheet is the source of truth for results, line-ups, referees and ratings; teams are created in the 5×5 season
// - manual changes win: a value is written only while it still equals what the last sync wrote (sync_baza,
//   rating_sync, echipa_sync); otherwise the difference is reported as a conflict and left alone
// - a match deleted by hand (meciuri_sterse "nr5:<nr>") is never re-created; a locked week is never touched
// - names link automatically only on an exact match (any word order, no diacritics); the rest wait in tabel_jucatori
// - status: FINAL SCORE = played and paid; TEST = paid but kept out of statistics; CANCELLED = cancelled; else scheduled
// - a sheet that reads wrong (a team called TEST / UPCOMING, a time or a number where a team or status belongs: columns
//   moved) stops the sync before anything is written
// - prudent (the scheduled run): a game that already has a score never changes teams, and a team missing from the
//   sheet's own "Team Names" list is not created; those wait in raport.oprite for an admin's manual run while every
//   other game syncs. Teams swapped in a game without a score are a normal schedule change and go through
// - line-up: up to 6 per side, the 6th listed is the sub ("Запасной 1/2 играл" says whether team 1's / team 2's sub
//   came on); captain = the first player listed
// - referees and operator: the "Судьи" sheet, else the day sheet's Staff block. A registered player who referees is added
//   to the referee list, linked to the player; "Один судья" (one referee) leaves the second seat empty; a name that is
//   neither a referee nor a player is reported

const NIGHT_UNTIL = 6;
const SEASON = "5x5-2026";
const STATUS = { "FINAL SCORE": "jucat", "FINAL": "jucat", "TEST": "test", "CANCELLED": "anulat", "CANCELED": "anulat" };
const ONE_REFEREE = /^(один судья|un singur arbitru|[-–—]+)$/i;
const STATUS_WORDS = new Set([...Object.keys(STATUS), "UPCOMING", "SCHEDULED", "START", "LIVE"]);
// a value that cannot be a team name: a status word, a time, a date or a plain number
const notATeam = (t) => { const u = String(t ?? "").trim().toUpperCase(); return STATUS_WORDS.has(u) || /^\d{1,2}:\d{2}/.test(u) || /^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(u) || /^\d+([.,]\d+)?$/.test(u); };
// Refuse a sheet whose columns are read in the wrong place; nothing has been written when this throws
export function checkSheet(sheet) {
  const bad = [];
  for (const r of sheet.rezultate ?? []) {
    for (const t of [r.a, r.b]) if (notATeam(t)) bad.push(`Results #${r.nr}: echipa „${t}”`);
    const st = String(r.status ?? "").trim();
    if (st && (/^\d/.test(st) || (!STATUS_WORDS.has(st.toUpperCase()) && !notATeam(st) && (sheet.rezultate ?? []).some(x => x.a === st || x.b === st)))) bad.push(`Results #${r.nr}: statut „${st}”`);
  }
  for (const z of sheet.zile ?? []) for (const b of z.blocuri ?? []) for (const t of [b.a, b.b]) if (t && notATeam(t)) bad.push(`${z.foaie} #${b.nr}: echipa „${t}”`);
  if (bad.length) throw new Error(`Tabelul 5×5 pare să-și fi schimbat structura (coloane adăugate sau mutate), nu s-a modificat nimic: ${bad.slice(0, 4).join("; ")}${bad.length > 4 ? ` … (${bad.length})` : ""}`);
}

const strip = (s) => String(s ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const words = (s) => strip(s).replace(/[^a-z ]+/g, " ").split(/\s+/).filter(Boolean);
export const nameKey = (s) => words(s).sort().join(" ");
function fold(t) {  // transliteration-tolerant skeleton: Kirill/Chiril, Volcianov/Volchanov, Dmitrii/Dmytro…
  for (const [a, b] of [["kh", "h"], ["sh", "s"], ["ch", "c"], ["ck", "c"], ["k", "c"], ["y", "i"], ["ii", "i"], ["iu", "u"], ["yu", "u"], ["w", "v"], ["ph", "f"], ["x", "cs"]]) t = t.split(a).join(b);
  return t.replace(/(.)\1+/g, "$1");
}
function similarity(a, b) {   // Ratcliff/Obershelp, like Python's difflib ratio
  const m = (x, y) => {
    if (!x || !y) return 0;
    let best = 0, bi = 0, bj = 0;
    for (let i = 0; i < x.length; i++) for (let j = 0; j < y.length; j++) {
      let k = 0; while (i + k < x.length && j + k < y.length && x[i + k] === y[j + k]) k++;
      if (k > best) { best = k; bi = i; bj = j; }
    }
    return best ? best + m(x.slice(0, bi), y.slice(0, bj)) + m(x.slice(bi + best), y.slice(bj + best)) : 0;
  };
  return (2 * m(a, b)) / (a.length + b.length || 1);
}
export function parseDate(s) {   // "14.12.2026" | "2026-12-14"
  let m = String(s ?? "").trim().match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  m = String(s ?? "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
export function parseTime(s) { const m = String(s ?? "").match(/(\d{1,2}):(\d{2})/); return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null; }
const yes = (s) => /^(true|1)$/i.test(String(s ?? "").trim());   // a sheet checkbox (TRUE / FALSE) or a typed 1 / 0
const num = (s) => { const n = Number(String(s ?? "").replace(",", ".").trim()); return String(s ?? "").trim() !== "" && Number.isFinite(n) ? n : null; };
function addDays(iso, n) { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const sessionDate = (cal, time) => time && Number(time.slice(0, 2)) < NIGHT_UNTIL ? addDays(cal, -1) : cal;
const mondayOf = (iso) => { const d = new Date(iso + "T00:00:00Z"); return addDays(iso, -((d.getUTCDay() + 6) % 7)); };
const pairs = (list) => (list ?? []).map(p => [num(p?.[0]), num(p?.[1])]).filter(p => p[0] != null || p[1] != null);

// supabase-js errors are plain objects: turn them into real errors so the message reaches the log
const fail = (error, what) => { throw new Error(`${what}: ${error?.message ?? JSON.stringify(error)}${error?.details ? ` (${error.details})` : ""}`); };

async function selectAll(q) {   // PostgREST caps a request at 1000 rows
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q().range(from, from + 999);
    if (error) fail(error, "Citire");
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

// Normalise the sheet: one entry per game number, results joined with the day-sheet block of the same number.
export function readSheet(sheet) {
  const games = new Map();
  for (const r of sheet.rezultate ?? []) {
    const nr = num(r.nr); const cal = parseDate(r.data); const ora = parseTime(r.ora);
    if (nr == null || !cal) continue;
    const status = STATUS[String(r.status ?? "").trim().toUpperCase()] ?? "programat";
    const ot = pairs(r.prelungiri).filter(p => (p[0] ?? 0) + (p[1] ?? 0) > 0);
    games.set(nr, { nr, cal, data: sessionDate(cal, ora), ora, status, statusTabel: String(r.status ?? "").trim(), a: String(r.a ?? "").trim(), b: String(r.b ?? "").trim(),
      sa: num(r.sa), sb: num(r.sb), detalii: { sferturi: pairs(r.sferturi), prelungiri: ot }, juc: null, arbitri: [], operator: "", rezerve: [] });
  }
  for (const z of sheet.zile ?? []) for (const b of z.blocuri ?? []) {
    const nr = num(b.nr); if (nr == null) continue;
    const g = games.get(nr) ?? (() => {    // a block whose game is not in Results yet: keep its line-up for later
      const cal = parseDate(b.data ?? z.data), ora = parseTime(b.ora);
      const x = { nr, data: cal ? sessionDate(cal, ora) : null, ora, status: "programat", statusTabel: "", a: String(b.a ?? "").trim(), b: String(b.b ?? "").trim(),
        sa: null, sb: null, detalii: null, juc: null, arbitri: [], operator: "", rezerve: [], faraRezultat: true };
      games.set(nr, x); return x;
    })();
    // Results without a start time (its "Time" column renamed or moved): the day tab's "Start time" stands in
    if (!g.ora && parseTime(b.ora)) { g.ora = parseTime(b.ora); if (g.cal) g.data = sessionDate(g.cal, g.ora); }
    g.juc = { a: String(b.a ?? "").trim(), b: String(b.b ?? "").trim(), jucA: b.jucA ?? [], jucB: b.jucB ?? [] };
    g.arbitri = (b.arbitri ?? []).map(s => String(s ?? "").trim()).filter(Boolean);
    g.operator = String(b.operator ?? "").trim();
    g.rezerve = [yes(b.rezerveIntrat?.[0]), yes(b.rezerveIntrat?.[1])];
  }
  for (const o of sheet.oficiali ?? []) {
    const g = games.get(num(o.nr)); if (!g) continue;
    const arb = (o.arbitri ?? []).map(s => String(s ?? "").trim()).filter(Boolean), op = String(o.operator ?? "").trim();
    if (arb.length) g.arbitri = arb;
    if (op) g.operator = op;
  }
  return [...games.values()].sort((x, y) => x.nr - y.nr);
}

export async function runSync5(db, sheet, { dry = false, prudent = false } = {}) {
  checkSheet(sheet);
  const raport = { conflicte: [], blocate: [], nume_noi: [], loturi_in_asteptare: [], echipe_noi: [], arbitri_necunoscuti: [], operatori_necunoscuti: [], arbitri_noi: [], schimbari: [], erori: [], oprite: [],
    rezumat: { scoruri_sterse: 0 } };
  const stats = { complet: true, ok: false, pagini: 1 + (sheet.zile?.length ?? 0), gasite: 0, inserate: 0, actualizate: 0, sterse: 0, ignorate: 0 };
  const note = (k, v) => raport[k].push(v);
  const games = readSheet(sheet);

  // ── registry state ──
  const { data: sez, error: sErr } = await db.from("sezoane").select("*").eq("cod", SEASON).maybeSingle();
  if (sErr) fail(sErr, "Sezon");
  if (!sez) throw new Error(`Sezonul ${SEASON} lipsește`);
  const echipe = await selectAll(() => db.from("echipe").select("id,nume,sezon_id").eq("sezon_id", sez.id).order("id"));
  const teamIdByName = new Map(echipe.map(e => [e.nume.trim().toLowerCase(), e.id]));
  const teamName = (id) => echipe.find(e => e.id === id)?.nume ?? id;
  const players = await selectAll(() => db.from("participanti").select("id,nume,prenume,rating,rating_sync,echipa_id,echipa_sync").order("id"));
  const playerName = (id) => { const p = players.find(x => x.id === id); return p ? `${p.nume} ${p.prenume}` : id; };
  const byExactKey = new Map();
  for (const p of players) { const k = nameKey(`${p.nume} ${p.prenume}`); byExactKey.set(k, [...(byExactKey.get(k) ?? []), p.id]); }
  const mapRows = await selectAll(() => db.from("tabel_jucatori").select("cheie,nume,participant_id,status,propunere_id,scor,echipa,rating,aparitii,prima_data,ultima_data").order("cheie"));
  const nameMap = new Map(mapRows.map(r => [r.cheie, r]));
  const arbitri = await selectAll(() => db.from("arbitri").select("id,nume,prenume,participant_id").order("id"));
  const refereeByKey = new Map(arbitri.map(a => [nameKey(`${a.nume} ${a.prenume}`), a.id]));
  const locked = new Set((await selectAll(() => db.from("saptamani_blocate").select("luni").order("luni"))).map(r => r.luni));
  const isLocked = (day) => !!day && locked.has(mondayOf(day));
  const tomb = new Set((await selectAll(() => db.from("meciuri_sterse").select("cheie").order("cheie"))).map(r => r.cheie));

  // ── 1. teams of the 5×5 season, created as the sheet names them ──
  const sheetTeams = new Set();
  for (const g of games) for (const n of [g.a, g.b, g.juc?.a, g.juc?.b]) if (n) sheetTeams.add(n);
  for (const n of sheet.echipe ?? []) if (String(n ?? "").trim()) sheetTeams.add(String(n).trim());
  const listed = new Set((sheet.echipe ?? []).map(n => String(n ?? "").trim().toLowerCase()));
  for (const n of sheetTeams) {
    if (teamIdByName.has(n.toLowerCase())) continue;
    if (prudent && !listed.has(n.toLowerCase())) { note("oprite", `echipă necunoscută „${n}”`); continue; }
    note("echipe_noi", n);
    if (dry) { teamIdByName.set(n.toLowerCase(), `nou-${n}`); continue; }
    const { data: e, error } = await db.from("echipe").insert({ nume: n, sezon_id: sez.id, activ: true }).select("id,nume,sezon_id").single();
    if (error) { note("erori", `Echipa ${n}: ${error.message}`); continue; }
    echipe.push(e); teamIdByName.set(n.toLowerCase(), e.id);
  }
  const teamId = (n) => teamIdByName.get(String(n ?? "").trim().toLowerCase()) ?? null;

  // ── 2. names: auto-link exact matches, queue the rest ──
  const seen = new Map();
  const see = (nume, echipa, rating, day, inLot = true) => {
    const k = nameKey(nume); if (!k) return;
    const s = seen.get(k) ?? { nume: String(nume).trim(), echipa, rating, n: 0, prima: day, ultima: day, lot: false };
    if (inLot) { s.n++; s.lot = true; } if (echipa) s.echipa = echipa; if (rating != null) s.rating = rating;
    if (day && (!s.prima || day < s.prima)) s.prima = day; if (day && (!s.ultima || day > s.ultima)) s.ultima = day;
    seen.set(k, s);
  };
  for (const g of games) if (g.juc) { g.juc.jucA.forEach(j => see(j[1], g.juc.a, num(j[2]), g.data)); g.juc.jucB.forEach(j => see(j[1], g.juc.b, num(j[2]), g.data)); }
  for (const r of sheet.jucatori ?? []) see(r[0], null, num(r[1]), null, false);

  const resolved = new Map();
  // every row sent in one upsert must carry the same columns: supabase-js writes a missing one as NULL
  const upserts = [];
  const nameRow = (x) => ({ cheie: x.cheie, nume: x.nume, participant_id: x.participant_id ?? null, status: x.status, propunere_id: x.propunere_id ?? null,
    scor: x.scor ?? null, echipa: x.echipa ?? null, rating: x.rating ?? null, aparitii: x.aparitii ?? 0, prima_data: x.prima_data ?? null, ultima_data: x.ultima_data ?? null });
  for (const [k, s] of seen) {
    const row = nameMap.get(k);
    if (row) {
      if (row.participant_id && row.status !== "in_asteptare") resolved.set(k, row.participant_id);
      // the 3×3 counters stay; only extend the date range and the latest team / rating
      const prima = [row.prima_data, s.prima].filter(Boolean).sort()[0] ?? null, ultima = [row.ultima_data, s.ultima].filter(Boolean).sort().pop() ?? null;
      if (s.lot && (prima !== row.prima_data || ultima !== row.ultima_data)) upserts.push(nameRow({ ...row, prima_data: prima, ultima_data: ultima, echipa: s.echipa || row.echipa, rating: s.rating ?? row.rating }));
      continue;
    }
    const base = { cheie: k, nume: s.nume, echipa: s.echipa || null, rating: s.rating, aparitii: s.n, prima_data: s.prima, ultima_data: s.ultima };
    const exact = byExactKey.get(k) ?? [];
    if (exact.length !== 1 && !s.lot) continue;           // only in "Player data", no game yet: not needed yet
    if (exact.length === 1) { resolved.set(k, exact[0]); upserts.push(nameRow({ ...base, status: "auto", participant_id: exact[0] })); continue; }
    const fk = words(s.nume).map(fold).sort().join(" ");
    let best = { id: null, scor: 0 };
    for (const p of players) { const sc = similarity(fk, words(`${p.nume} ${p.prenume}`).map(fold).sort().join(" ")); if (sc > best.scor) best = { id: p.id, scor: sc }; }
    const propunere = best.scor >= 0.72 ? best.id : null;
    upserts.push(nameRow({ ...base, status: "in_asteptare", participant_id: null, propunere_id: propunere, scor: Math.round(best.scor * 100) / 100 }));
    note("nume_noi", { nume: s.nume, echipa: s.echipa, propunere: propunere ? playerName(propunere) : null, scor: Math.round(best.scor * 100) / 100 });
  }
  if (!dry) for (let i = 0; i < upserts.length; i += 500) {
    const { error } = await db.from("tabel_jucatori").upsert(upserts.slice(i, i + 500), { onConflict: "cheie" });
    if (error) fail(error, "Nume din tabel");
  }

  // ── 3. ratings (Level) and current team (the team of the player's latest 5×5 game) — only while unchanged by hand ──
  const level = new Map(); const lastTeam = new Map();
  for (const r of sheet.jucatori ?? []) { const pid = resolved.get(nameKey(r[0])); const lv = num(r[1]); if (pid && lv != null) level.set(pid, lv); }
  for (const g of games) if (g.juc && g.data && g.status !== "anulat") for (const [side, list] of [["a", g.juc.jucA], ["b", g.juc.jucB]]) for (const j of list) {
    const pid = resolved.get(nameKey(j[1])); if (!pid) continue;
    const lv = num(j[2]); if (lv != null && !level.has(pid)) level.set(pid, lv);
    const tid = teamId(g.juc[side]); const prev = lastTeam.get(pid);
    if (tid && (!prev || g.data > prev.data || (g.data === prev.data && g.nr > prev.nr))) lastTeam.set(pid, { tid, data: g.data, nr: g.nr });
  }
  for (const p of players) {
    const patch = {};
    const lvl = level.get(p.id);
    if (lvl != null && lvl >= 0 && lvl <= 100 && p.rating !== lvl) {
      if (p.rating_sync == null || p.rating === p.rating_sync) { patch.rating = lvl; patch.rating_sync = lvl; }
      else note("conflicte", { tip: "rating", jucator: playerName(p.id), aplicatie: p.rating, tabel: lvl });
    } else if (lvl != null && p.rating_sync !== lvl && p.rating === lvl) patch.rating_sync = lvl;
    const tid = lastTeam.get(p.id)?.tid;
    if (tid && !String(tid).startsWith("nou-") && p.echipa_id !== tid) {
      // a 3×3 team is history, not a manual choice: moving off it is always allowed
      const onOldSeason = p.echipa_id && !echipe.some(e => e.id === p.echipa_id);
      if (onOldSeason || p.echipa_sync == null || p.echipa_id === p.echipa_sync) { patch.echipa_id = tid; patch.echipa_sync = tid; patch.rol_echipa = "jucător"; patch.nr_echipa = null; }
      else note("conflicte", { tip: "echipă", jucator: playerName(p.id), aplicatie: teamName(p.echipa_id), tabel: teamName(tid) });
    }
    if (Object.keys(patch).length) {
      if ("rating" in patch || "echipa_id" in patch) note("schimbari", { jucator: playerName(p.id), ...("rating" in patch ? { rating: `${p.rating ?? "—"} → ${patch.rating}` } : {}), ...("echipa_id" in patch ? { echipa: teamName(patch.echipa_id) } : {}) });
      if (!dry) { const { error } = await db.from("participanti").update(patch).eq("id", p.id); if (error) note("erori", `${playerName(p.id)}: ${error.message}`); }
    }
  }

  // ── 4. matches ──
  const matches = await selectAll(() => db.from("meciuri").select("*").eq("sezon_id", sez.id).order("id"));
  const byNr = new Map(matches.filter(m => m.nr != null).map(m => [Number(m.nr), m]));
  const stamp = new Date().toISOString();
  const cur = (m) => ({ data: m.data, ora: String(m.ora ?? "").slice(0, 5), a: m.echipa_a_id, b: m.echipa_b_id, sa: m.scor_a ?? null, sb: m.scor_b ?? null, st: m.status, ot: !!m.prelungiri });
  const same = (x, y) => x.data === y.data && x.ora === y.ora && x.a === y.a && x.b === y.b && (x.sa ?? null) === (y.sa ?? null) && (x.sb ?? null) === (y.sb ?? null) && x.st === y.st && !!x.ot === !!y.ot;
  for (const g of games) {
    if (g.faraRezultat) continue;                                            // line-up only, not in Results yet
    const a = teamId(g.a), b = teamId(g.b);
    if (!a || !b || a === b) { stats.ignorate++; continue; }
    stats.gasite++;
    if (tomb.has(`nr5:${g.nr}`)) continue;                                  // deleted by hand — stays deleted
    const scored = g.sa != null && g.sb != null && g.sa !== g.sb && (g.status === "jucat" || g.status === "test");
    const m = byNr.get(g.nr);
    // a time the sheet no longer gives keeps the one already saved
    const want = { data: g.data, ora: g.ora ?? String(m?.ora ?? "").slice(0, 5), a, b, sa: scored ? g.sa : null, sb: scored ? g.sb : null, st: g.status === "jucat" && !scored ? "programat" : g.status, ot: scored && g.detalii.prelungiri.length > 0 };
    if (!m) {
      if (isLocked(g.data)) { note("blocate", { nr: g.nr, data: g.data, motiv: "meci nou într-o săptămână blocată" }); continue; }
      note("schimbari", { nr: g.nr, nou: `${g.a} – ${g.b}`, data: g.data, ora: g.ora, status: want.st, scor: scored ? `${g.sa}:${g.sb}` : null });
      const row = { nr: g.nr, data: g.data, ora: g.ora || null, echipa_a_id: a, echipa_b_id: b, scor_a: want.sa, scor_b: want.sb, prelungiri: want.ot, status: want.st,
        scor_detalii: scored ? g.detalii : null, sursa: "tabel", sync_baza: { ...want, lot: {} }, sincronizat_la: stamp, tabel_actualizat_la: stamp };
      if (!dry) {
        const { data: ins, error } = await db.from("meciuri").insert(row).select("*").single();
        if (error) { note("erori", `#${g.nr}: ${error.message}`); continue; }
        matches.push(ins); byNr.set(g.nr, ins);
      } else byNr.set(g.nr, { id: `nou-${g.nr}`, ...row });
      stats.inserate++;
      continue;
    }
    const now = cur(m);
    const baza = m.sync_baza && m.sync_baza.data ? m.sync_baza : null;
    const untouched = !baza || same(now, { ...baza, st: baza.st ?? now.st });
    const patch = {};
    if (!same(now, want)) {
      if (!untouched) note("conflicte", { tip: "meci", nr: g.nr, aplicatie: `${teamName(now.a)} ${now.sa ?? "–"}:${now.sb ?? "–"} ${teamName(now.b)} · ${now.data} ${now.ora} · ${now.st}`, tabel: `${g.a} ${want.sa ?? "–"}:${want.sb ?? "–"} ${g.b} · ${want.data} ${want.ora} · ${want.st}` });
      else if (isLocked(now.data) || isLocked(want.data)) note("blocate", { nr: g.nr, data: now.data, motiv: "meciul diferă în tabel" });
      else if (prudent && now.sa != null && (now.a !== a || now.b !== b)) {
        note("oprite", `#${g.nr} are deja scor, iar tabelul schimbă echipele: ${teamName(now.a)} – ${teamName(now.b)} → ${g.a} – ${g.b}`);
        g.oprit = true; continue;
      }
      else {
        Object.assign(patch, { data: want.data, ora: want.ora || null, echipa_a_id: a, echipa_b_id: b, scor_a: want.sa, scor_b: want.sb, prelungiri: want.ot, status: want.st, scor_detalii: scored ? g.detalii : null });
        note("schimbari", { nr: g.nr, inainte: `${teamName(now.a)} ${now.sa ?? "–"}:${now.sb ?? "–"} ${teamName(now.b)} · ${now.st}`, dupa: `${g.a} ${want.sa ?? "–"}:${want.sb ?? "–"} ${g.b} · ${want.st}` });
      }
    } else if (scored && JSON.stringify(m.scor_detalii ?? null) !== JSON.stringify(g.detalii) && untouched && !isLocked(now.data)) patch.scor_detalii = g.detalii;
    if (untouched && !isLocked(now.data) && (!baza || !same({ ...baza, st: baza.st ?? now.st }, want))) { patch.sync_baza = { ...want, lot: baza?.lot ?? {} }; patch.tabel_actualizat_la = stamp; }
    const teamsChange = "echipa_a_id" in patch && (patch.echipa_a_id !== now.a || patch.echipa_b_id !== now.b);
    if ("scor_a" in patch && now.sa != null && patch.scor_a == null) raport.rezumat.scoruri_sterse++;
    const leaving = teamsChange ? [now.a, now.b].filter(id => id !== patch.echipa_a_id && id !== patch.echipa_b_id) : [];
    if (leaving.length) patch.sync_baza = { ...(patch.sync_baza ?? baza ?? want), lot: Object.fromEntries(Object.entries(baza?.lot ?? {}).filter(([id]) => !leaving.includes(id))) };
    if (Object.keys(patch).length && !isLocked(now.data)) {
      if (!dry) {
        // The line-up of a team that leaves the game goes first: saving the game recalculates the pay of every line in it,
        // and the database refuses a line whose team is not playing. If the game then fails to save, the line-up is put back.
        let removed = [];
        if (leaving.length) {
          const old = await db.from("meci_jucatori").select("meci_id,echipa_id,participant_id,rol,a_intrat,nr_tricou").eq("meci_id", m.id).in("echipa_id", leaving);
          if (old.error) { note("erori", `#${g.nr} loturi: ${old.error.message}`); continue; }
          removed = old.data ?? [];
          const del = await db.from("meci_jucatori").delete().eq("meci_id", m.id).in("echipa_id", leaving);
          if (del.error) { note("erori", `#${g.nr} loturi: ${del.error.message}`); continue; }
        }
        const { data: up, error } = await db.from("meciuri").update(patch).eq("id", m.id).select("*").single();
        if (error) {
          note("erori", `#${g.nr}: ${error.message}`);
          if (removed.length) { const back = await db.from("meci_jucatori").insert(removed); if (back.error) note("erori", `#${g.nr} loturi: ${back.error.message}`); }
          continue;
        }
        Object.assign(m, up);
      } else Object.assign(m, patch);
      if ("scor_a" in patch || "status" in patch || "data" in patch) stats.actualizate++;
    }
  }

  // ── 5. line-ups and referees ──
  const ids = matches.map(m => m.id).filter(id => !String(id).startsWith("nou-"));
  const roster = new Map(), refs = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    for (const x of await selectAll(() => db.from("meci_jucatori").select("meci_id,echipa_id,participant_id,rol,a_intrat").in("meci_id", chunk).order("meci_id"))) roster.set(x.meci_id, [...(roster.get(x.meci_id) ?? []), x]);
    for (const x of await selectAll(() => db.from("meci_arbitri").select("meci_id,arbitru_id,pozitie").in("meci_id", chunk).order("meci_id"))) refs.set(x.meci_id, [...(refs.get(x.meci_id) ?? []), x]);
  }
  // a simulation has not removed the line-ups of the teams that leave a game: leave them out
  for (const m of matches) if (roster.has(m.id)) roster.set(m.id, roster.get(m.id).filter(x => x.echipa_id === m.echipa_a_id || x.echipa_id === m.echipa_b_id));
  const sideKey = (list) => list.map(x => `${x.participant_id}:${x.rol}:${x.a_intrat === false ? 0 : 1}`).sort();
  for (const g of games) {
    const m = byNr.get(g.nr); if (!m || !g.juc || g.oprit) continue;
    if (String(m.id).startsWith("nou-")) continue;
    for (const [side, juc, label] of [["a", g.juc.jucA, g.juc.a], ["b", g.juc.jucB, g.juc.b]]) {
      const tid = teamId(label);
      if (!tid || (tid !== m.echipa_a_id && tid !== m.echipa_b_id) || !juc.length) continue;
      const pids = [], missing = [];
      juc.forEach(j => { const pid = resolved.get(nameKey(j[1])); if (pid) pids.push(pid); else missing.push(String(j[1]).trim()); });
      if (missing.length) { note("loturi_in_asteptare", { nr: g.nr, data: g.data, echipa: label, nume: missing }); continue; }
      if (new Set(pids).size !== pids.length) { note("erori", `#${g.nr} ${label}: același jucător apare de două ori`); continue; }
      const cap = 0;   // the sheet lists the captain first
      const subIdx = juc.length >= 6 ? juc.length - 1 : -1;
      const subIn = g.rezerve[side === "a" ? 0 : 1];
      const want = pids.map((pid, i) => ({ participant_id: pid, rol: i === cap ? "căpitan" : i === subIdx ? "rezervă" : "jucător", a_intrat: i === subIdx ? subIn : true, nr_tricou: juc[i][0] ? String(juc[i][0]) : null }));
      const curSide = (roster.get(m.id) ?? []).filter(x => x.echipa_id === tid);
      const baza = m.sync_baza?.lot?.[tid];
      const untouched = !baza || JSON.stringify(sideKey(curSide)) === JSON.stringify([...baza].sort());
      if (JSON.stringify(sideKey(curSide)) === JSON.stringify(sideKey(want))) {
        if (!baza && !dry && !isLocked(m.data)) { const nb = { ...(m.sync_baza ?? {}), lot: { ...(m.sync_baza?.lot ?? {}), [tid]: sideKey(want) } }; await db.from("meciuri").update({ sync_baza: nb }).eq("id", m.id); m.sync_baza = nb; }
        continue;
      }
      if (!untouched) { note("conflicte", { tip: "lot", nr: g.nr, echipa: label, aplicatie: curSide.map(x => playerName(x.participant_id)), tabel: pids.map(playerName) }); continue; }
      if (isLocked(m.data)) { note("blocate", { nr: g.nr, data: m.data, motiv: `lotul ${label} diferă în tabel` }); continue; }
      const clash = (roster.get(m.id) ?? []).filter(x => x.echipa_id !== tid && pids.includes(x.participant_id));
      if (clash.length) { note("erori", `#${g.nr}: ${clash.map(x => playerName(x.participant_id)).join(", ")} apare la ambele echipe`); continue; }
      note("schimbari", { nr: g.nr, lot: label, inainte: curSide.map(x => playerName(x.participant_id)), dupa: want.map(x => playerName(x.participant_id) + (x.rol === "căpitan" ? " (C)" : x.rol === "rezervă" ? (x.a_intrat ? " (rezervă, a intrat)" : " (rezervă)") : "")) });
      if (dry) continue;
      const del = await db.from("meci_jucatori").delete().eq("meci_id", m.id).eq("echipa_id", tid);
      if (del.error) { note("erori", `#${g.nr} ${label}: ${del.error.message}`); continue; }
      const ins = await db.from("meci_jucatori").insert(want.map(x => ({ meci_id: m.id, echipa_id: tid, ...x })));
      if (ins.error) {
        if (curSide.length) await db.from("meci_jucatori").insert(curSide.map(x => ({ meci_id: m.id, echipa_id: tid, participant_id: x.participant_id, rol: x.rol, a_intrat: x.a_intrat })));
        note("erori", `#${g.nr} ${label}: ${ins.error.message}`); continue;
      }
      roster.set(m.id, [...(roster.get(m.id) ?? []).filter(x => x.echipa_id !== tid), ...want.map(x => ({ ...x, echipa_id: tid }))]);
      const nb = { ...(m.sync_baza ?? {}), lot: { ...(m.sync_baza?.lot ?? {}), [tid]: sideKey(want) } };
      await db.from("meciuri").update({ sync_baza: nb, tabel_actualizat_la: stamp }).eq("id", m.id); m.sync_baza = nb;
    }
  }

  // ── 6. referees and operator ──
  const ops = new Map(); let withOps = true;
  for (let i = 0; i < ids.length && withOps; i += 200) {
    const { data, error } = await db.from("meci_operatori").select("meci_id,participant_id").in("meci_id", ids.slice(i, i + 200));
    if (error) withOps = false;                      // the table comes with migration 20261229120000: without it, no operators
    else for (const x of data ?? []) ops.set(x.meci_id, x.participant_id);
  }
  const personId = (n) => {
    const k = nameKey(n), row = nameMap.get(k), exact = byExactKey.get(k) ?? [];
    return resolved.get(k) ?? (row?.status !== "in_asteptare" ? row?.participant_id : null) ?? (exact.length === 1 ? exact[0] : null);
  };
  const refereeId = async (n) => {
    const known = refereeByKey.get(nameKey(n)); if (known) return known;
    const pid = personId(n); if (!pid) return null;
    let id = arbitri.find(a => a.participant_id === pid)?.id;
    if (!id) {
      const p = players.find(x => x.id === pid);
      if (dry) id = `nou-${pid}`;
      else {
        const { data, error } = await db.from("arbitri").insert({ nume: p.nume, prenume: p.prenume, participant_id: pid }).select("id").single();
        if (error) { note("erori", `Arbitru ${n}: ${error.message}`); return null; }
        id = data.id;
      }
      note("arbitri_noi", playerName(pid));
    }
    refereeByKey.set(nameKey(n), id);
    return id;
  };
  for (const g of games) {
    const m = byNr.get(g.nr); if (!m || g.oprit || String(m.id).startsWith("nou-")) continue;
    const lockedDay = isLocked(m.data); let differs = false;
    if (g.arbitri.length) {
      const want = [];
      for (const [i, n] of g.arbitri.slice(0, 2).entries()) {
        if (ONE_REFEREE.test(n)) continue;
        const id = lockedDay ? refereeByKey.get(nameKey(n)) ?? `?${n}` : await refereeId(n);
        if (id) { if (!want.some(x => x.arbitru_id === id)) want.push({ arbitru_id: id, pozitie: i + 1 }); } else note("arbitri_necunoscuti", { nr: g.nr, nume: n });
      }
      const cur = refs.get(m.id) ?? [], key = (l) => l.map(x => `${x.pozitie}:${x.arbitru_id}`).sort().join(",");
      if (key(cur) !== key(want)) {
        if (lockedDay) differs = true;
        else {
          note("schimbari", { nr: g.nr, arbitri: g.arbitri.slice(0, 2).join(", ") });
          if (!dry) {
            const del = await db.from("meci_arbitri").delete().eq("meci_id", m.id);
            const ins = del.error || !want.length ? del : await db.from("meci_arbitri").insert(want.map(x => ({ meci_id: m.id, ...x })));
            if (ins.error) note("erori", `#${g.nr} arbitri: ${ins.error.message}`);
          }
        }
      }
    }
    if (withOps && g.operator) {
      const pid = personId(g.operator);
      if (!pid) note("operatori_necunoscuti", { nr: g.nr, nume: g.operator });
      else if (ops.get(m.id) !== pid) {
        if (lockedDay) differs = true;
        else {
          note("schimbari", { nr: g.nr, operator: g.operator });
          if (!dry) {
            const { error } = await db.from("meci_operatori").upsert([{ meci_id: m.id, participant_id: pid }], { onConflict: "meci_id" });
            if (error) note("erori", `#${g.nr} operator: ${error.message}`);
          }
        }
      }
    }
    if (differs) note("blocate", { nr: g.nr, data: m.data, motiv: "arbitrii sau operatorul diferă în tabel" });
  }

  raport.echipe_noi = [...new Set(raport.echipe_noi)];
  stats.ok = raport.erori.length === 0 && raport.oprite.length === 0;
  const eroare = [raport.erori.length ? `${raport.erori.length} erori: ${raport.erori.slice(0, 3).join("; ")}` : "",
    raport.oprite.length ? `De confirmat cu „Sincronizează”: ${raport.oprite.slice(0, 3).join("; ")}` : ""].filter(Boolean).join(" · ") || null;
  if (!dry) await db.from("sync_rezultate").insert({ ...stats, sursa: "tabel5", detalii: { ...raport, dryRun: dry }, eroare });
  return { ...stats, dryRun: dry, ...raport };
}
