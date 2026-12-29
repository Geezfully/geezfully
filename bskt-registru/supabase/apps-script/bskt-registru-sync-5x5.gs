/**
 * @OnlyCurrentDoc
 * (tells Google the script only needs THIS spreadsheet, so it never asks for access to all of the owner's sheets)
 */
/**
 * BSKT Registru — read-only link between the 5×5 spreadsheet and https://geezfully.com/bskt-registru/
 *
 * The registry app fetches this script's web-app URL every few minutes. The script answers only when the
 * request carries the secret key (set in Script properties as CHEIE), and it never changes the spreadsheet.
 *
 * Setup (once, by someone with edit access to the 5×5 spreadsheet):
 *   1. Extensions → Apps Script → "+" next to Files → Script → name it bskt-registru-sync-5x5 → paste this file there → Save.
 *      Put it in a NEW file: never replace or edit scripts already in the project. Nothing here writes to the spreadsheet.
 *   2. Project Settings (gear) → Script properties → Add: CHEIE = <the key shown in the app, Setări → Tabel Google 5×5>.
 *   3. Deploy → New deployment → type "Web app" → Execute as: Me → Who has access: Anyone → Deploy → Authorize.
 *   4. Copy the web-app URL (…/exec) and paste it in the app (Setări → Tabel Google 5×5).
 * After editing this script later: Deploy → Manage deployments → edit → Version: New version (the URL stays the same).
 *
 * If you cannot deploy from inside the spreadsheet (no Deploy rights there): run the same file as your OWN script,
 * outside the spreadsheet, allowed by Google to read spreadsheets only:
 *   1. script.google.com → New project → paste this file into Code.gs → Save.
 *   2. Services (+ next to "Services" on the left) → Google Sheets API → Add (identifier: Sheets).
 *   3. Project Settings → tick "Show appsscript.json"; in appsscript.json add
 *        "oauthScopes": ["https://www.googleapis.com/auth/spreadsheets.readonly"]
 *      (read-only: Google itself refuses any write to any spreadsheet from this script). The script then reads
 *      through the Sheets API, because SpreadsheetApp.openById demands the full edit permission.
 *   4. Script properties: CHEIE = the app's key, and SHEET_ID = the long id in the 5×5 sheet's address
 *      (docs.google.com/spreadsheets/d/<SHEET_ID>/edit). Then deploy as in steps 3–4 above.
 *
 * Layout read (BSKT CUP 5×5 Chisinau). Columns are found by their HEADINGS, never by position, so inserting or
 * moving a column does not shift the data (21.12.2026 a column added after Time did exactly that). A heading that
 * cannot be found makes the script answer with an error, and the register then changes nothing.
 *   Results:  heading row with Match# · Date · Time · Match status · Team 1 · Team 2 · 1–4 quarter · Overtime1–3 ·
 *             Result · Winner (quarters, overtimes and Result span two columns: team 1, team 2).
 *   Day sheets named dd.mm.yyyy: one block per game — "Match#" with the number to its right, "Start time" with the
 *             time to its right; next row: team 1, "vs", team 2; then a row of headings "Jersey#", "Name", "Level"
 *             for each side, a sub-heading row, and 6 player rows; referees to the right of "Judge 1" / "Judge 2";
 *             "Запасной 1 играл" / "Запасной 2 играл" columns say (1 / 0) whether team 1's / team 2's sub came on.
 *   Player data: headings Name · Level · Team Names (the 5×5 teams).
 *   Судьи (optional): one row per game — № · Судья 1 · Судья 2 · Оператор. The day sheets repeat these names in their
 *             hidden Staff columns (Judge 1 / Judge 2 / Camera), which stand in when this sheet or a heading is missing.
 */

const SHEET_RESULTS = 'Results';
const SHEET_PLAYERS = 'Player data';
const SHEET_STAFF = 'Судьи';
const DAY_SHEET = /^\d{2}\.\d{2}\.\d{4}$/;   // 14.12.2026 — "Day template" and anything else are ignored

let TZ_ = 'Europe/Chisinau';

function doGet(e) {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('CHEIE');
  if (!key || !e || !e.parameter || e.parameter.cheie !== key) return out_({ error: 'unauthorized' });
  const sheetId = props.getProperty('SHEET_ID');   // set only when the script lives outside the spreadsheet
  const book = sheetId ? apiBook_(sheetId) : appBook_(SpreadsheetApp.getActiveSpreadsheet());
  TZ_ = book.timeZone || TZ_;
  const days = book.names.filter(n => DAY_SHEET.test(n));
  const got = book.read([{ sheet: SHEET_RESULTS }, { sheet: SHEET_PLAYERS }, { sheet: SHEET_STAFF }].concat(days.map(n => ({ sheet: n }))));
  try {
    const res = results_(got[0]);
    const players = players_(got[1]);
    return out_({
      format: '5x5',
      generat: new Date().toISOString(),
      coloane: res.coloane,
      rezultate: res.rows,
      zile: days.map((n, i) => day_(n, got[3 + i])),
      oficiali: staff_(got[2]),
      jucatori: players.jucatori,
      echipe: players.echipe,
    });
  } catch (err) {
    return out_({ error: String(err && err.message || err) });   // the register logs it and changes nothing
  }
}

// Two ways to read the same cells, both read-only. read() takes [{ sheet, fromRow?, width? }] (no fromRow = the whole
// sheet from A1) and gives back, per item, { raw, shown } (stored values / values as displayed, rows padded to the same
// width), or null when the sheet does not exist.
// Inside the spreadsheet: SpreadsheetApp, limited to this one file by @OnlyCurrentDoc.
function appBook_(ss) {
  return {
    timeZone: ss.getSpreadsheetTimeZone(),
    names: ss.getSheets().map(sh => sh.getName()),
    read: (items) => items.map(it => {
      const sh = ss.getSheetByName(it.sheet);
      if (!sh) return null;
      let range;
      if (it.fromRow) {
        const last = sh.getLastRow();
        if (last < it.fromRow) return { raw: [], shown: [] };
        range = sh.getRange(it.fromRow, 1, last - it.fromRow + 1, it.width);
      } else range = sh.getDataRange();
      return { raw: range.getValues(), shown: range.getDisplayValues() };
    }),
  };
}
// Outside the spreadsheet: the Sheets API (advanced service "Sheets") with the spreadsheets.readonly permission only.
// Dates and times come as serial numbers (days since 30.12.1899), handled in date_ / time_.
function apiBook_(id) {
  const meta = Sheets.Spreadsheets.get(id, { fields: 'properties.timeZone,sheets.properties.title' });
  const names = (meta.sheets || []).map(s => s.properties.title);
  const col = (n) => { let t = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) t = String.fromCharCode(65 + (n - 1) % 26) + t; return t; };
  return {
    timeZone: meta.properties && meta.properties.timeZone,
    names,
    read: (items) => {
      const present = items.filter(it => names.indexOf(it.sheet) >= 0);
      const ranges = present.map(it => "'" + it.sheet.replace(/'/g, "''") + "'" + (it.fromRow ? '!A' + it.fromRow + ':' + col(it.width) : ''));
      const get = (opts) => ranges.length ? (Sheets.Spreadsheets.Values.batchGet(id, Object.assign({ ranges: ranges }, opts)).valueRanges || []) : [];
      const shown = get({ valueRenderOption: 'FORMATTED_VALUE' });
      const raw = get({ valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'SERIAL_NUMBER' });
      return items.map(it => {
        const i = present.indexOf(it);
        if (i < 0) return null;
        const s = (shown[i] && shown[i].values) || [], r = (raw[i] && raw[i].values) || [];
        const rows = Math.max(s.length, r.length);
        let width = it.width || 0;
        for (let k = 0; k < rows; k++) width = Math.max(width, (s[k] || []).length, (r[k] || []).length);
        const pad = (row) => { const o = []; for (let c = 0; c < width; c++) o.push(row && row[c] !== undefined ? row[c] : ''); return o; };
        const out = { raw: [], shown: [] };
        for (let k = 0; k < rows; k++) { out.raw.push(pad(r[k])); out.shown.push(pad(s[k]).map(String)); }
        return out;
      });
    },
  };
}

// Headings are compared without case and spaces: "Overtime 1" = "Overtime1", "Match status" = "matchstatus"
const hkey_ = (x) => String(x == null ? '' : x).toLowerCase().replace(/\s+/g, '');
const findCol_ = (row, label) => (row || []).findIndex(x => hkey_(x) === hkey_(label));

// One object per game row that has a number, a date and both teams
function results_(d) {
  if (!d) throw new Error('Foaia "' + SHEET_RESULTS + '" lipsește');
  const raw = d.raw, v = d.shown;
  let h = -1;
  for (let r = 0; r < Math.min(v.length, 8) && h < 0; r++) if (findCol_(v[r], 'Match#') >= 0) h = r;
  if (h < 0) throw new Error('Foaia "' + SHEET_RESULTS + '": nu găsesc rândul cu titlul Match#');
  const head = v[h];
  const col = {};
  [['nr', 'Match#'], ['data', 'Date'], ['ora', 'Time'], ['status', 'Match status'], ['a', 'Team 1'], ['b', 'Team 2'],
   ['q1', '1 quarter'], ['q2', '2 quarter'], ['q3', '3 quarter'], ['q4', '4 quarter'],
   ['ot1', 'Overtime1'], ['ot2', 'Overtime2'], ['ot3', 'Overtime3'], ['rez', 'Result'], ['castigator', 'Winner']]
    .forEach(([k, label]) => { col[k] = findCol_(head, label); });
  // the start time: "Time Local" first (the sheet has "Time Kyiv" and "Time Local" since 21.12), else any "Time…" heading
  if (col.ora < 0) col.ora = findCol_(head, 'Time Local');
  if (col.ora < 0) col.ora = head.findIndex(x => /^time/.test(hkey_(x)));
  const missing = ['nr', 'data', 'status', 'a', 'b', 'rez'].filter(k => col[k] < 0);
  if (missing.length) throw new Error('Foaia "' + SHEET_RESULTS + '": lipsesc coloanele ' + missing.join(', '));
  const at = (r, c) => (c >= 0 && v[r][c] !== undefined ? v[r][c] : '');
  const pair = (r, c) => [at(r, c), c >= 0 ? at(r, c + 1) : ''];
  const out = [];
  for (let r = h + 1; r < v.length; r++) {
    if (!/^\d+$/.test(String(at(r, col.nr)).trim()) || at(r, col.a) === '' || at(r, col.b) === '') continue;
    out.push({
      nr: at(r, col.nr), data: date_(raw[r][col.data], at(r, col.data)),
      ora: col.ora >= 0 ? time_(raw[r][col.ora], at(r, col.ora)) : '', status: at(r, col.status),
      a: at(r, col.a), b: at(r, col.b),
      sferturi: [pair(r, col.q1), pair(r, col.q2), pair(r, col.q3), pair(r, col.q4)],
      prelungiri: [pair(r, col.ot1), pair(r, col.ot2), pair(r, col.ot3)],
      sa: at(r, col.rez), sb: at(r, col.rez + 1), castigator: at(r, col.castigator),
    });
  }
  return { rows: out, coloane: head.filter(x => x !== '') };
}

// Referees and operator of every game: [{ nr, arbitri: [first, second], operator }], or null when the sheet cannot be read
function staff_(d) {
  if (!d) return null;
  const v = d.shown;
  let h = -1;
  for (let r = 0; r < Math.min(v.length, 8) && h < 0; r++) if (findCol_(v[r], 'Судья 1') >= 0) h = r;
  if (h < 0) return null;
  const cn = findCol_(v[h], '№'), c1 = findCol_(v[h], 'Судья 1'), c2 = findCol_(v[h], 'Судья 2'), co = findCol_(v[h], 'Оператор');
  if (cn < 0 || c2 < 0 || co < 0) return null;
  return v.slice(h + 1).filter(r => /^\d+$/.test(String(r[cn]).trim()))
    .map(r => ({ nr: r[cn], arbitri: [r[c1], r[c2]], operator: r[co] }));
}

// One day sheet: { foaie, data, blocuri: [{ nr, ora, a, b, castigator, arbitri, operator, rezerveIntrat, jucA, jucB }] }
// Every position is taken from the labels of the block, so a column inserted in a day sheet does not shift the data.
function day_(name, d) {
  const v = d ? d.shown : [], raw = d ? d.raw : [];
  const cell = (r, c) => (c >= 0 && v[r] && v[r][c] !== undefined ? v[r][c] : '');
  // Match# and Start time always have a value: take the first filled cell to the right (up to 3), skipping an added column
  const rightOf = (r, c) => { if (c < 0) return -1; for (let k = c + 1; k <= c + 3; k++) if (cell(r, k) !== '') return k; return c + 1; };
  const blocuri = [];
  for (let r = 0; r < v.length; r++) {
    let cm = findCol_(v[r], 'Match#');
    if (cm < 0 && findCol_(v[r], 'Start time') > 0) cm = 0;   // the label typed over (22.12: "x"): the row is still a game
    if (cm < 0) continue;
    let hr = -1;                                   // the heading row "Jersey# · Name · Level"
    for (let k = r + 1; k <= r + 4 && k < v.length && hr < 0; k++) if (findCol_(v[k], 'Jersey#') >= 0) hr = k;
    if (hr < 0) throw new Error('Foaia "' + name + '": meciul de pe rândul ' + (r + 1) + ' nu are titlurile Jersey# / Name / Level');
    const heads = v[hr].map(hkey_);
    const jerseys = heads.reduce((a, x, i) => (x === 'jersey#' ? a.concat(i) : a), []);
    if (jerseys.length < 2) throw new Error('Foaia "' + name + '": meciul de pe rândul ' + (r + 1) + ' nu are două loturi');
    const colAfter = (from, label) => { for (let c = from; c < heads.length; c++) if (heads[c] === hkey_(label)) return c; return -1; };
    const sideCols = (j) => [j, colAfter(j, 'Name'), colAfter(j, 'Level')];
    const [cA, cB] = jerseys;
    const playerRows = [2, 3, 4, 5, 6, 7].map(k => hr + k);   // after the heading and the sub-heading (G W L %) rows
    const side = (cols) => playerRows.map(k => cols.map(c => cell(k, c))).filter(p => p[1] !== '');
    // Winner / Judge are often empty, so their value is the cell right next to the label
    const label = (text) => { for (let k = r; k <= hr + 7; k++) { const c = findCol_(v[k], text); if (c >= 0) return cell(k, c + 1); } return ''; };
    const ct = rightOf(r, findCol_(v[r], 'Start time'));
    const s1 = findCol_(v[hr], 'Запасной 1 играл'), s2 = findCol_(v[hr], 'Запасной 2 играл');
    let subs = ['', ''];
    for (let i = playerRows.length - 1; i >= 0; i--) { const k = playerRows[i]; if (cell(k, s1) !== '' || cell(k, s2) !== '') { subs = [cell(k, s1), cell(k, s2)]; break; } }
    blocuri.push({ nr: cell(r, rightOf(r, cm)), ora: ct >= 0 ? time_(raw[r] ? raw[r][ct] : '', cell(r, ct)) : '', castigator: label('Winner'),
                   a: cell(r + 1, cA), b: cell(r + 1, cB), arbitri: [label('Judge 1'), label('Judge 2')], operator: label('Camera'), rezerveIntrat: subs,
                   jucA: side(sideCols(cA)), jucB: side(sideCols(cB)) });
    r = hr + 7;
  }
  return { foaie: name, data: name, blocuri };
}

// Player data: [Name, Level] and the list of 5×5 team names, by their headings
function players_(d) {
  if (!d || !d.shown.length) return { jucatori: [], echipe: [] };
  const v = d.shown, head = v[0];
  const cn = findCol_(head, 'Name'), cl = findCol_(head, 'Level'), ct = findCol_(head, 'Team Names');
  if (cn < 0 || cl < 0) throw new Error('Foaia "' + SHEET_PLAYERS + '": lipsesc coloanele Name / Level');
  const rows = v.slice(1);
  return {
    jucatori: rows.filter(r => r[cn] !== '').map(r => [r[cn], r[cl]]),
    echipe: ct >= 0 ? rows.map(r => r[ct]).filter(n => n !== '') : [],
  };
}

// Dates and times go out as "dd.MM.yyyy" / "HH:mm" regardless of the spreadsheet's locale
function date_(raw, shown) {
  if (raw instanceof Date) return Utilities.formatDate(raw, TZ_, 'dd.MM.yyyy');
  if (typeof raw === 'number' && raw > 1) return Utilities.formatDate(new Date(Date.UTC(1899, 11, 30) + Math.floor(raw) * 86400000), 'UTC', 'dd.MM.yyyy');
  return String(shown || '').trim();
}
function time_(raw, shown) {
  const t = String(shown || '').trim();
  const m = t.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?/);
  const pad = (n) => ('0' + n).slice(-2);
  if (m && m[3]) { let h = Number(m[1]); const pm = /p/i.test(m[3]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; return pad(h) + ':' + m[2]; }
  let r = null;   // the stored time in minutes after midnight, when the cell holds a real date/time
  if (raw instanceof Date) { const f = Utilities.formatDate(raw, TZ_, 'HH:mm:ss').split(':').map(Number); r = Math.round(f[0] * 60 + f[1] + f[2] / 60) % 1440; }
  else if (typeof raw === 'number' && isFinite(raw) && (m || raw % 1 !== 0)) r = Math.round((raw - Math.floor(raw)) * 1440) % 1440;
  if (r !== null) {
    if (!m) return pad(Math.floor(r / 60)) + ':' + pad(r % 60);
    const h = Number(m[1]) % 12, mi = Number(m[2]);   // 12-hour display without am/pm: pick the reading closest to the stored value
    const am = h * 60 + mi, pm = (h + 12) * 60 + mi, dist = (x) => Math.min(Math.abs(x - r), 1440 - Math.abs(x - r));
    const best = Number(m[1]) >= 13 ? Number(m[1]) * 60 + mi : (dist(pm) < dist(am) ? pm : am);
    return pad(Math.floor(best / 60)) + ':' + m[2];
  }
  return m ? pad(Number(m[1])) + ':' + m[2] : t;
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
