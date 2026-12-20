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
 *   2. Project Settings → tick "Show appsscript.json"; in appsscript.json add
 *        "oauthScopes": ["https://www.googleapis.com/auth/spreadsheets.readonly"]
 *      (read-only: Google itself refuses any write to any spreadsheet from this script).
 *   3. Script properties: CHEIE = the app's key, and SHEET_ID = the long id in the 5×5 sheet's address
 *      (docs.google.com/spreadsheets/d/<SHEET_ID>/edit). Then deploy as in steps 3–4 above.
 *
 * Layout read (BSKT CUP 5×5 Chisinau):
 *   Results:  B Match# · C Date · D Time · E Match status · F Team 1 · G Team 2 · H–O quarters 1–4 (team 1, team 2)
 *             · P–U overtimes 1–3 · V–W Result · X Winner
 *   Day sheets named dd.mm.yyyy: one block per game — "Match#" in A with the number in B and the start time in D;
 *             next row: team 1 in A, "vs" in I, team 2 in J; four rows down: players [Jersey#, Name, Level] in A–C and
 *             J–L (6 rows); referees next to "Judge 1"/"Judge 2" (S → T); on the last player row, U / V = whether
 *             team 1's / team 2's sub came on (1 / 0).
 *   Player data: B Name · C Level; I Team Names (the 5×5 teams).
 */

const SHEET_RESULTS = 'Results';
const SHEET_PLAYERS = 'Player data';
const DAY_SHEET = /^\d{2}\.\d{2}\.\d{4}$/;   // 14.12.2026 — "Day template" and anything else are ignored

let TZ_ = 'Europe/Chisinau';

function doGet(e) {
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty('CHEIE');
  if (!key || !e || !e.parameter || e.parameter.cheie !== key) return out_({ error: 'unauthorized' });
  const sheetId = props.getProperty('SHEET_ID');   // set only when the script lives outside the spreadsheet
  const ss = sheetId ? SpreadsheetApp.openById(sheetId) : SpreadsheetApp.getActiveSpreadsheet();
  TZ_ = ss.getSpreadsheetTimeZone() || TZ_;
  const players = players_(ss);
  return out_({
    format: '5x5',
    generat: new Date().toISOString(),
    rezultate: results_(ss),
    zile: days_(ss),
    jucatori: players.jucatori,
    echipe: players.echipe,
  });
}

// One object per game row that has a number, a date and both teams
function results_(ss) {
  const sh = ss.getSheetByName(SHEET_RESULTS);
  if (!sh || sh.getLastRow() < 3) return [];
  const range = sh.getRange(3, 1, sh.getLastRow() - 2, 24);
  const raw = range.getValues(), v = range.getDisplayValues();
  const pair = (r, c) => [v[r][c], v[r][c + 1]];
  const out = [];
  for (let r = 0; r < v.length; r++) {
    if (v[r][1] === '' || v[r][5] === '' || v[r][6] === '') continue;
    out.push({
      nr: v[r][1], data: date_(raw[r][2], v[r][2]), ora: time_(raw[r][3], v[r][3]), status: v[r][4],
      a: v[r][5], b: v[r][6],
      sferturi: [pair(r, 7), pair(r, 9), pair(r, 11), pair(r, 13)],
      prelungiri: [pair(r, 15), pair(r, 17), pair(r, 19)],
      sa: v[r][21], sb: v[r][22], castigator: v[r][23],
    });
  }
  return out;
}

// One entry per day sheet: { foaie, data, blocuri: [{ nr, ora, a, b, castigator, arbitri, rezerveIntrat, jucA, jucB }] }
function days_(ss) {
  return ss.getSheets().filter(sh => DAY_SHEET.test(sh.getName())).map(sh => {
    const range = sh.getDataRange();
    const v = range.getDisplayValues(), raw = range.getValues();
    const cell = (r, c) => (v[r] && v[r][c] !== undefined ? v[r][c] : '');
    const blocuri = [];
    for (let r = 0; r + 4 < v.length; r++) {
      if (cell(r, 0) !== 'Match#') continue;
      const side = (c) => [4, 5, 6, 7, 8, 9].map(k => [cell(r + k, c), cell(r + k, c + 1), cell(r + k, c + 2)]).filter(p => p[1] !== '');
      const judge = (label) => { for (let k = 0; k < 6; k++) if (cell(r + k, 18) === label) return cell(r + k, 19); return ''; };
      let subs = ['', ''];
      for (let k = 9; k >= 4; k--) if (cell(r + k, 20) !== '' || cell(r + k, 21) !== '') { subs = [cell(r + k, 20), cell(r + k, 21)]; break; }
      blocuri.push({ nr: cell(r, 1), ora: time_(raw[r][3], cell(r, 3)), castigator: cell(r, 15),
                     a: cell(r + 1, 0), b: cell(r + 1, 9), arbitri: [judge('Judge 1'), judge('Judge 2')], rezerveIntrat: subs,
                     jucA: side(0), jucB: side(9) });
    }
    return { foaie: sh.getName(), data: sh.getName(), blocuri };
  });
}

// Player data: [Name, Level] and the list of 5×5 team names (column I)
function players_(ss) {
  const sh = ss.getSheetByName(SHEET_PLAYERS);
  if (!sh || sh.getLastRow() < 2) return { jucatori: [], echipe: [] };
  const v = sh.getRange(2, 1, sh.getLastRow() - 1, 9).getDisplayValues();
  return {
    jucatori: v.filter(r => r[1] !== '').map(r => [r[1], r[2]]),
    echipe: v.map(r => r[8]).filter(n => n !== ''),
  };
}

// Dates and times go out as "dd.MM.yyyy" / "HH:mm" regardless of the spreadsheet's locale
function date_(raw, shown) {
  return raw instanceof Date ? Utilities.formatDate(raw, TZ_, 'dd.MM.yyyy') : String(shown || '').trim();
}
function time_(raw, shown) {
  const t = String(shown || '').trim();
  const m = t.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?/);
  const pad = (n) => ('0' + n).slice(-2);
  if (m && m[3]) { let h = Number(m[1]); const pm = /p/i.test(m[3]); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; return pad(h) + ':' + m[2]; }
  if (raw instanceof Date) {
    const f = Utilities.formatDate(raw, TZ_, 'HH:mm:ss').split(':').map(Number);
    const r = Math.round(f[0] * 60 + f[1] + f[2] / 60) % 1440;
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
