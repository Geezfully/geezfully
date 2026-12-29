/* BSKT Registru — local test mode. Active ONLY on localhost / 127.0.0.1 with ?test in the address; inert anywhere else.
   Reads come from the live database under the signed-in admin's own session; every write — and the tables and columns
   the 5×5 season adds (sezoane, meci_arbitri, meci_operatori, tabel5_config, echipe.sezon_id, meciuri.status …) — stays in this
   browser (localStorage "bskt-test-v1"). Nothing is ever written to the live database from here. */
(function(){
  const ON = ['localhost','127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('test');
  window.LOCAL_TEST = ON;
  if(!ON) return;
  // ?test&offline: no sign-in and no live data at all — a local copy (_local/offline.json) stands in for the database
  const OFFLINE = new URLSearchParams(location.search).has('offline');
  window.LOCAL_TEST_OFFLINE = OFFLINE;
  // &azi=2026-12-30 : the app behaves as if today were that day (periods, presets, default act month)
  const AZI = new URLSearchParams(location.search).get('azi');
  if(/^\d{4}-\d{2}-\d{2}$/.test(AZI||'')) window.addEventListener('DOMContentLoaded', ()=>{ window.todayISO = ()=>AZI; });

  const KEY = 'bskt-test-v1';
  const SEZ3 = '00000000-0000-4000-8000-000000000303', SEZ5 = '00000000-0000-4000-8000-000000000505';
  // what the migration 20261220120000_sezon_5x5 adds, until it is applied
  const SEED = {
    sezoane: [
      { id:SEZ3, cod:'3x3-2026', nume:'3×3 · septembrie–noiembrie 2026', format:'3x3', de_la:'2026-09-19', pana_la:'2026-11-30', jucatori_lot:4 },
      { id:SEZ5, cod:'5x5-2026', nume:'5×5 · din decembrie 2026', format:'5x5', de_la:'2026-12-01', pana_la:null, jucatori_lot:6 },
    ],
    tarife_plata: [['căpitan','victorie',369.75],['căpitan','înfrângere',297.5],['jucător','victorie',318.75],['jucător','înfrângere',250.75],['rezervă','victorie',318.75],['rezervă','înfrângere',250.75]]
      .map(([rol,situatie,net])=>({ id:`seed-tarif-${rol}-${situatie}`, valabil_de_la:'2026-12-01', rol, situatie, net, retinere_pct:15, observatie:null })),
    tabel5_config: [{ id:true, url:null, cheie:null, activ:false, actualizat_la:null }],
    app_config: [
      { key:'tarif_administrator', value:JSON.stringify({ zi:1200, deLa:'2026-12-01' }) },
      { key:'tarif_operator', value:JSON.stringify({ jucator:85, capitan:102, deLa:'2026-12-01' }) },   // migration 20261229120000
      { key:'tarif_manager', value:JSON.stringify({ eurMeci:8, cursEur:null, deLa:'2026-12-01' }) },
    ],
  };
  const LOCAL_ONLY = new Set(['sezoane','meci_arbitri','meci_operatori','tabel5_config']);
  // tables read in full once and filtered here (their new columns don't exist live yet, or local rows mix in often)
  const FULL = new Set(['echipe','meciuri','meci_jucatori','participanti','tabel_jucatori','arbitri','tarife_plata','app_config','saptamani_blocate','meciuri_sterse']);
  const PK = { app_config:'key', saptamani_blocate:'luni', meciuri_sterse:'cheie', tabel_jucatori:'cheie', tabel5_config:'id', tabel_config:'id' };
  const pkOf = t => PK[t] || 'id';
  const REL = {   // embedded selects the app and the sync use
    'meci_jucatori>meciuri': { many:false, fk:'meci_id' },
    'meciuri>meci_jucatori': { many:true, fk:'meci_id' },
    'meci_arbitri>meciuri': { many:false, fk:'meci_id' },
    'meciuri>meci_arbitri': { many:true, fk:'meci_id' },
  };

  let ov = load();
  function load(){ try { return JSON.parse(localStorage.getItem(KEY)) || blank(); } catch(e){ return blank(); } }
  function blank(){ return { ins:{}, upd:{}, del:{} }; }
  function save(){ try { localStorage.setItem(KEY, JSON.stringify(ov)); } catch(e){ console.warn('test mode: overlay not saved', e); } window.dispatchEvent(new Event('bskt-test-change')); }
  const uuid = () => crypto.randomUUID();
  const clone = o => JSON.parse(JSON.stringify(o));

  let raw = null;            // the real client, captured before the app wraps it
  let client = null;         // the app's client, as wrapped here
  const cache = new Map();   // table → live rows (FULL tables)
  let offlineSnap = null;
  async function liveAll(t){
    if(LOCAL_ONLY.has(t) && !OFFLINE) return [];
    if(OFFLINE){
      offlineSnap ||= fetch('_local/offline.json', { cache:'no-store' }).then(r=>r.json());
      const rows = (await offlineSnap)[t] || [];
      return t==='sezoane' || t==='tabel5_config' ? [] : rows;
    }
    if(cache.has(t)) return cache.get(t);
    const p = (async()=>{
      const out = [];
      for(let from=0;; from+=1000){
        const { data, error } = await raw.from(t).select('*').range(from, from+999);
        if(error) throw error;
        out.push(...(data||[]));
        if(!data || data.length<1000) break;
      }
      return newRates(t, out);
    })();
    cache.set(t, p);
    return p;
  }
  // what the migration 20261229120000 does to the live rows: the 5×5 rates given as gross, on every game from 01.12.2026
  const RATE_DEC = { 370:369.75, 300:297.5, 320:318.75, 250:250.75 };
  async function newRates(t, rows){
    if(t==='tarife_plata') return rows.filter(r=>r.valabil_de_la!=='2026-12-01');   // the seeded rows stand in
    if(t!=='meci_jucatori') return rows;
    const dec = new Set((await liveAll('meciuri')).filter(m=>m.data>='2026-12-01').map(m=>m.id));
    return rows.map(r=>{ const net = dec.has(r.meci_id) ? RATE_DEC[Number(r.suma_net)] : null; if(!net) return r;
      const brut = Math.round(net/0.85*100)/100; return { ...r, suma_net:net, suma_bruta:brut, retinere:Math.round((brut-net)*100)/100 }; });
  }
  function virtualCols(t, r){
    if(t==='echipe') r.sezon_id ??= SEZ3;
    if(t==='meciuri'){
      r.sezon_id ??= SEZ3;
      r.status ??= (r.scor_a!=null && r.scor_b!=null) ? 'jucat' : 'programat';
      if(r.scor_detalii===undefined) r.scor_detalii = null;
    }
    if(t==='meci_jucatori'){ r.a_intrat ??= true; if(r.nr_tricou===undefined) r.nr_tricou = null; }
    if(t==='app_config' && r.key==='tarif_arbitri'){ try { const v = typeof r.value==='string' ? JSON.parse(r.value) : r.value; if(v.meci==null || v.meci===120) r.value = JSON.stringify({ ...v, meci:119, meciDeLa:'2026-12-01' }); } catch(_){} }
    return r;
  }
  // the live rows of a table with this browser's changes applied (inserted, changed, deleted rows; seeded rows)
  function merge(t, live){
    const pk = pkOf(t), del = new Set(ov.del[t]||[]), upd = ov.upd[t]||{};
    const rows = live.filter(r=>!del.has(String(r[pk]))).map(r=>virtualCols(t, upd[r[pk]] ? { ...r, ...upd[r[pk]] } : { ...r }));
    const have = new Set(rows.map(r=>String(r[pk])));
    for(const s of SEED[t]||[]) if(!have.has(String(s[pk])) && !del.has(String(s[pk]))){ rows.push(virtualCols(t, upd[s[pk]] ? { ...clone(s), ...upd[s[pk]] } : clone(s))); have.add(String(s[pk])); }
    for(const r of ov.ins[t]||[]) if(!have.has(String(r[pk]))) rows.push(virtualCols(t, { ...r }));
    return rows;
  }
  async function rowsOf(t){ return merge(t, await liveAll(t)); }

  // ── filters ──
  const get = (r, col) => col.includes('.') ? col.split('.').reduce((o,k)=>o==null?o:o[k], r) : r[col];
  const cmp = (a, b) => (a==null) - (b==null) || (typeof a==='number' && typeof b==='number' ? a-b : String(a).localeCompare(String(b)));
  const eqv = (a, b) => a===b || (a!=null && b!=null && String(a)===String(b));
  function test(r, f){
    const v = get(r, f.col);
    switch(f.op){
      case 'eq': return eqv(v, f.val);
      case 'neq': return !eqv(v, f.val);
      case 'gt': return v!=null && cmp(v, f.val) > 0;
      case 'gte': return v!=null && cmp(v, f.val) >= 0;
      case 'lt': return v!=null && cmp(v, f.val) < 0;
      case 'lte': return v!=null && cmp(v, f.val) <= 0;
      case 'in': return (f.val||[]).some(x=>eqv(v, x));
      case 'is': return f.val===null ? v==null : v===f.val;
      case 'not': return !test(r, { col:f.col, op:f.sub, val:f.val });
      default: console.warn('test mode: unknown filter', f); return true;
    }
  }
  function splitTop(s){ const out=[]; let d=0, cur=''; for(const ch of s){ if(ch==='(') d++; if(ch===')') d--; if(ch===',' && !d){ out.push(cur.trim()); cur=''; } else cur+=ch; } if(cur.trim()) out.push(cur.trim()); return out; }
  function embedsOf(sel){ return splitTop(sel||'*').map(x=>x.match(/^(\w+)(!inner)?\s*\((.*)\)$/)).filter(Boolean).map(m=>({ rel:m[1], inner:!!m[2], cols:m[3] })); }

  async function run(t, q){
    let rows = await rowsOf(t);
    const emb = embedsOf(q.select);
    for(const e of emb){
      const rel = REL[`${t}>${e.rel}`]; if(!rel){ console.warn('test mode: unknown relation', t, e.rel); continue; }
      const other = await rowsOf(e.rel);
      if(rel.many){
        const by = new Map(); other.forEach(o=>{ const k=o[rel.fk]; if(!by.has(k)) by.set(k, []); by.get(k).push(o); });
        rows = rows.map(r=>({ ...r, [e.rel]: by.get(r.id)||[] }));
      } else {
        const by = new Map(other.map(o=>[o.id, o]));
        rows = rows.map(r=>({ ...r, [e.rel]: by.get(r[rel.fk]) || null }));
      }
    }
    const ownF = q.filters.filter(f=>!emb.some(e=>f.col.startsWith(e.rel+'.')));
    const embF = q.filters.filter(f=>emb.some(e=>f.col.startsWith(e.rel+'.')));
    rows = rows.filter(r=>ownF.every(f=>test(r, f)));
    for(const e of emb){
      const mine = embF.filter(f=>f.col.startsWith(e.rel+'.'));
      const rel = REL[`${t}>${e.rel}`]; if(!rel) continue;
      if(rel.many){
        rows = rows.map(r=>({ ...r, [e.rel]: r[e.rel].filter(o=>mine.every(f=>test(o, { ...f, col:f.col.slice(e.rel.length+1) }))) }));
        if(e.inner) rows = rows.filter(r=>r[e.rel].length);
        const lim = q.foreignLimit[e.rel]; if(lim!=null) rows = rows.map(r=>({ ...r, [e.rel]: r[e.rel].slice(0, lim) }));
      } else {
        rows = rows.filter(r=>mine.every(f=>test(r, f)));
        if(e.inner) rows = rows.filter(r=>r[e.rel]);
      }
    }
    for(const o of [...q.orders].reverse()) rows.sort((a,b)=>{ const c = cmp(get(a,o.col), get(b,o.col)); return o.asc ? c : -c; });
    const count = rows.length;
    if(q.range) rows = rows.slice(q.range[0], q.range[1]+1);
    if(q.limit!=null) rows = rows.slice(0, q.limit);
    return { rows, count };
  }

  // ── writes (with what the database triggers would do) ──
  function persistRow(t, row){
    const pk = pkOf(t), k = String(row[pk]);
    const ins = ov.ins[t] ||= [];
    const i = ins.findIndex(r=>String(r[pk])===k);
    if(i>=0){ ins[i] = row; return; }
    (ov.upd[t] ||= {})[k] = row;
  }
  function isLocalRow(t, k){ return (ov.ins[t]||[]).some(r=>String(r[pkOf(t)])===String(k)); }
  async function tarifFor(rol, sit, day){
    const tar = (await rowsOf('tarife_plata')).filter(r=>r.rol===rol && r.situatie===sit && r.valabil_de_la<=day).sort((a,b)=>b.valabil_de_la.localeCompare(a.valabil_de_la))[0];
    return tar || null;
  }
  async function pay(row){
    const m = (await rowsOf('meciuri')).find(x=>x.id===row.meci_id);
    if(!m) return row;
    const own = row.echipa_id===m.echipa_a_id ? m.scor_a : m.scor_b, opp = row.echipa_id===m.echipa_a_id ? m.scor_b : m.scor_a;
    if(own==null || opp==null || !['jucat','test'].includes(m.status)){ return { ...row, suma_net:null, retinere:null, suma_bruta:null }; }
    const tar = await tarifFor(row.rol, own>opp ? 'victorie' : 'înfrângere', m.data);
    if(!tar) return { ...row, suma_net:null, retinere:null, suma_bruta:null };
    const net = Number(tar.net), brut = Math.round(net/(1-Number(tar.retinere_pct)/100)*100)/100;
    return { ...row, suma_net:net, suma_bruta:brut, retinere:Math.round((brut-net)*100)/100 };
  }
  async function repayMatch(meciId){
    for(const r of (await rowsOf('meci_jucatori')).filter(x=>x.meci_id===meciId)) persistRow('meci_jucatori', await pay(r));
  }
  async function before(t, row, isNew, prev){
    if(isNew){
      if(!PK[t] && row.id==null) row.id = uuid();
      if('created_at' in row || isNew) row.created_at ??= new Date().toISOString();
    }
    if(t==='echipe'){ row.activ ??= true; row.sezon_id ??= SEZ5; }
    if(t==='meciuri'){
      const teams = await rowsOf('echipe');
      const a = teams.find(e=>e.id===row.echipa_a_id), b = teams.find(e=>e.id===row.echipa_b_id);
      if(a && b && a.sezon_id!==b.sezon_id) throw { message:'Echipele unui meci trebuie să fie din același sezon', code:'P0001' };
      if(a) row.sezon_id = a.sezon_id;
      if(isNew){ row.status ??= (row.scor_a!=null && row.scor_b!=null) ? 'jucat' : 'programat'; row.sursa ??= 'manual'; row.prelungiri ??= false; }
      // as trigger meci_status_din_scor
      const scored = row.scor_a!=null && row.scor_b!=null;
      if(row.status==='programat' && scored && (isNew || !prev || prev.status===row.status)) row.status = 'jucat';
      if(row.status==='jucat' && !scored) row.status = 'programat';
    }
    if(t==='meci_jucatori'){ row.a_intrat ??= true; row.rol ??= 'jucător'; Object.assign(row, await pay(row)); }
    return row;
  }
  async function unique(t, row){
    if(!['meci_jucatori','echipe','meciuri','meci_arbitri','meci_operatori'].includes(t)) return;
    const rows = await rowsOf(t), pk = pkOf(t);
    const clash = (cols) => rows.some(r=>String(r[pk])!==String(row[pk]) && cols.every(c=>c==='nume' ? String(r.nume).toLowerCase()===String(row.nume).toLowerCase() : eqv(r[c], row[c])));
    const rules = { meci_jucatori:[['meci_id','participant_id']], echipe:[['sezon_id','nume']], meciuri:[['sezon_id','nr']], meci_arbitri:[['meci_id','pozitie'],['meci_id','arbitru_id']], meci_operatori:[['meci_id']] }[t] || [];
    for(const cols of rules) if(cols.every(c=>row[c]!=null) && clash(cols)) throw { message:`duplicate key value violates unique constraint (${t}: ${cols.join(', ')})`, code:'23505' };
  }
  async function write(t, q){
    const pk = pkOf(t), out = [];
    if(q.kind==='insert' || q.kind==='upsert'){
      const list = Array.isArray(q.payload) ? q.payload : [q.payload];
      const conflict = (q.opts?.onConflict || pk).split(',').map(s=>s.trim());
      for(const p of list){
        let row = clone(p);
        if(q.kind==='upsert'){
          const existing = (await rowsOf(t)).find(r=>conflict.every(c=>eqv(r[c], row[c])));
          if(existing){ row = await before(t, { ...existing, ...row }, false); persistRow(t, row); out.push(row); continue; }
        }
        row = await before(t, row, true);
        await unique(t, row);
        (ov.ins[t] ||= []).push(row); out.push(row);
        if(t==='meciuri') await repayMatch(row.id);
      }
    } else {
      const { rows } = await run(t, { ...q, select:'*', orders:[], range:null, limit:null, foreignLimit:{} });
      for(const r of rows){
        if(q.kind==='update'){
          let row = await before(t, { ...r, ...clone(q.payload) }, false, r);
          await unique(t, row);
          persistRow(t, row); out.push(row);
          if(t==='meciuri') await repayMatch(row.id);
        } else {
          const k = String(r[pk]);
          if(isLocalRow(t, k)) ov.ins[t] = ov.ins[t].filter(x=>String(x[pk])!==k);
          else (ov.del[t] ||= []).push(k);
          if(ov.upd[t]) delete ov.upd[t][k];
          out.push(r);
          if(t==='meciuri'){   // cascades + "deleted by hand" memory
            for(const c of ['meci_jucatori','meci_arbitri','meci_operatori']) for(const x of (await rowsOf(c)).filter(x=>x.meci_id===r.id)){ const kk=String(x.id); if(isLocalRow(c, kk)) ov.ins[c]=ov.ins[c].filter(y=>String(y.id)!==kk); else (ov.del[c] ||= []).push(kk); }
            if(r.nr!=null) (ov.ins.meciuri_sterse ||= []).push({ cheie:(r.sezon_id===SEZ5?'nr5:':'nr:')+r.nr, sters_de:null, sters_la:new Date().toISOString() });
          }
        }
      }
    }
    save();
    return out;
  }

  // ── a supabase-js-shaped query builder ──
  function builder(t){
    const q = { select:null, selectOpts:null, filters:[], orders:[], range:null, limit:null, foreignLimit:{}, kind:'select', payload:null, opts:null, single:null };
    const b = {
      select(cols, opts){ q.select = cols||'*'; q.selectOpts = opts||null; return b; },
      insert(p, opts){ q.kind='insert'; q.payload=p; q.opts=opts||null; return b; },
      upsert(p, opts){ q.kind='upsert'; q.payload=p; q.opts=opts||null; return b; },
      update(p){ q.kind='update'; q.payload=p; return b; },
      delete(){ q.kind='delete'; return b; },
      eq(c,v){ q.filters.push({col:c, op:'eq', val:v}); return b; },
      neq(c,v){ q.filters.push({col:c, op:'neq', val:v}); return b; },
      gt(c,v){ q.filters.push({col:c, op:'gt', val:v}); return b; },
      gte(c,v){ q.filters.push({col:c, op:'gte', val:v}); return b; },
      lt(c,v){ q.filters.push({col:c, op:'lt', val:v}); return b; },
      lte(c,v){ q.filters.push({col:c, op:'lte', val:v}); return b; },
      in(c,v){ q.filters.push({col:c, op:'in', val:v}); return b; },
      is(c,v){ q.filters.push({col:c, op:'is', val:v}); return b; },
      not(c,op,v){ q.filters.push({col:c, op:'not', sub:op, val:v}); return b; },
      order(c, o){ if(o?.foreignTable) return b; q.orders.push({ col:c, asc:o?.ascending!==false }); return b; },
      limit(n, o){ if(o?.foreignTable) q.foreignLimit[o.foreignTable]=n; else q.limit=n; return b; },
      range(a, z){ q.range=[a, z]; return b; },
      single(){ q.single='single'; return b; },
      maybeSingle(){ q.single='maybe'; return b; },
      then(ok, ko){ return exec().then(ok, ko); },
    };
    async function exec(){
      try {
        if(q.kind!=='select'){
          const rows = await write(t, q);
          if(q.single) return rows.length ? { data:rows[0], error:null } : { data:null, error:q.single==='single' ? { message:'0 rows' } : null };
          return { data:q.select ? rows : null, error:null };
        }
        let rows, count;
        if(OFFLINE || FULL.has(t) || LOCAL_ONLY.has(t)) ({ rows, count } = await run(t, q));
        else {   // pass-through read, then this browser's rows of that table mixed in
          let live = raw.from(t).select(q.select||'*', q.selectOpts||undefined);
          for(const f of q.filters) live = f.op==='not' ? live.not(f.col, f.sub, f.val) : live[f.op](f.col, f.val);
          for(const o of q.orders) live = live.order(o.col, { ascending:o.asc });
          if(q.range) live = live.range(q.range[0], q.range[1]);
          if(q.limit!=null) live = live.limit(q.limit);
          const res = await live;
          if(res.error) return res;
          if(q.selectOpts?.head) return res;
          const extra = (ov.ins[t]||[]).filter(r=>q.filters.every(f=>test(r, f)));
          const del = new Set(ov.del[t]||[]), upd = ov.upd[t]||{}, pk = pkOf(t);
          rows = [...(res.data||[]).filter(r=>!del.has(String(r[pk]))).map(r=>upd[r[pk]] ? { ...r, ...upd[r[pk]] } : r), ...extra];
          for(const o of [...q.orders].reverse()) rows.sort((a,b)=>{ const c=cmp(get(a,o.col), get(b,o.col)); return o.asc ? c : -c; });
          if(q.limit!=null) rows = rows.slice(0, q.limit);
          count = res.count ?? rows.length;
        }
        if(q.selectOpts?.head) return { data:null, count, error:null };
        if(q.single){
          if(rows.length>1 && q.single==='single') return { data:null, error:{ message:'more than one row' } };
          if(!rows.length) return { data:null, error:q.single==='single' ? { message:'0 rows', code:'PGRST116' } : null };
          return { data:rows[0], error:null, count };
        }
        return { data:rows, error:null, count };
      } catch(e){ console.error('test mode', t, q, e); return { data:null, error:e?.message ? e : { message:String(e) } }; }
    }
    return b;
  }

  // ── RPCs: statistics and day checks computed here; writes emulated or refused ──
  async function stats(kind, args){
    const from = args?.p_de_la || null, to = args?.p_pana_la || null;
    const ms = (await rowsOf('meciuri')).filter(m=>m.scor_a!=null && m.scor_b!=null && m.status==='jucat' && (!from || m.data>=from) && (!to || m.data<=to));
    if(kind==='echipe'){
      const acc = new Map();
      const add = (id, pf, pa) => { const e = acc.get(id) || { echipa_id:id, meciuri:0, victorii:0, infrangeri:0, puncte_marcate:0, puncte_primite:0, d:0 }; e.meciuri++; if(pf>pa) e.victorii++; else e.infrangeri++; e.puncte_marcate+=pf; e.puncte_primite+=pa; e.d+=pf-pa; acc.set(id, e); };
      ms.forEach(m=>{ add(m.echipa_a_id, m.scor_a, m.scor_b); add(m.echipa_b_id, m.scor_b, m.scor_a); });
      return [...acc.values()].map(e=>({ ...e, win_rate:e.meciuri ? Math.round(e.victorii/e.meciuri*10000)/10000 : null, diferenta_pe_meci:e.meciuri ? Math.round(e.d/e.meciuri*10)/10 : null }));
    }
    const byId = new Map(ms.map(m=>[m.id, m])), teams = new Map((await rowsOf('echipe')).map(e=>[e.id, e.nume]));
    const acc = new Map();
    for(const r of await rowsOf('meci_jucatori')){
      const m = byId.get(r.meci_id); if(!m) continue;
      const diff = r.echipa_id===m.echipa_a_id ? m.scor_a-m.scor_b : m.scor_b-m.scor_a;
      const e = acc.get(r.participant_id) || { participant_id:r.participant_id, meciuri:0, victorii:0, infrangeri:0, d:0, meciuri_capitan:0, victorii_capitan:0, meciuri_rezerva:0, total_net:0, total_retinere:0, total_brut:0, echipe:new Set() };
      e.meciuri++; if(diff>0) e.victorii++; else e.infrangeri++; e.d+=diff;
      if(r.rol==='căpitan'){ e.meciuri_capitan++; if(diff>0) e.victorii_capitan++; }
      if(r.rol==='rezervă') e.meciuri_rezerva++;
      e.total_net+=Number(r.suma_net||0); e.total_retinere+=Number(r.retinere||0); e.total_brut+=Number(r.suma_bruta||0);
      e.echipe.add(teams.get(r.echipa_id)); acc.set(r.participant_id, e);
    }
    return [...acc.values()].map(e=>({ ...e, win_rate:Math.round(e.victorii/e.meciuri*10000)/10000, plus_minus:Math.round(e.d/e.meciuri*10)/10, echipe:[...e.echipe].sort().join(', ') }));
  }
  async function dayCheck(args){
    const ms = await rowsOf('meciuri'), rs = await rowsOf('meci_jucatori');
    const de = args?.p_de || ms.map(m=>m.data).sort()[0], pana = args?.p_pana || new Date(Date.now()-6*3600e3).toISOString().slice(0,10);
    const sides = new Map(); rs.forEach(r=>{ const k=r.meci_id+'|'+r.echipa_id; sides.set(k, (sides.get(k)||0)+1); });
    const last3 = ms.filter(m=>m.sezon_id===SEZ3).map(m=>m.data).sort().pop() || '';
    const out = [];
    for(let d=de; d && d<=pana; ){
      const day = ms.filter(m=>m.data===d && m.status!=='anulat');
      const withRes = day.filter(m=>m.scor_a!=null && m.scor_b!=null && m.scor_a!==m.scor_b);
      const empty = withRes.reduce((n,m)=>n+(sides.get(m.id+'|'+m.echipa_a_id)?0:1)+(sides.get(m.id+'|'+m.echipa_b_id)?0:1), 0);
      out.push({ data:d, meciuri:day.length, cu_rezultat:withRes.length, loturi_goale:empty, asteptate:(d<'2026-12-01' && d<=last3) ? 24 : day.length, meciuri_dublate:0, jucatori_dubli:0 });
      const x = new Date(d+'T00:00:00Z'); x.setUTCDate(x.getUTCDate()+1); d = x.toISOString().slice(0,10);
    }
    return out;
  }
  async function rpc(fn, args){
    try {
      if(fn==='statistici_echipe') return { data:await stats('echipe', args), error:null };
      if(fn==='statistici_jucatori') return { data:await stats('jucatori', args), error:null };
      if(fn==='verificare_zile') return { data:await dayCheck(args), error:null };
      if(fn==='blocheaza_saptamana'){
        if(args.p_blocat) await write('saptamani_blocate', { kind:'upsert', payload:{ luni:args.p_luni, blocat_de:null }, opts:{ onConflict:'luni' }, filters:[] });
        else await write('saptamani_blocate', { kind:'delete', filters:[{ col:'luni', op:'eq', val:args.p_luni }] });
        return { data:null, error:null };
      }
      if(fn==='recalculeaza_plati'){
        const ms = (await rowsOf('meciuri')).filter(m=>m.data>=args.p_de_la);
        for(const m of ms) await repayMatch(m.id); save();
        return { data:ms.length, error:null };
      }
      if(fn==='seteaza_tabel5_config'){
        if(args.p_url && !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(args.p_url)) return { data:null, error:{ message:'Adresa trebuie să fie linkul aplicației web Apps Script (https://script.google.com/macros/s/…/exec)' } };
        const cur = (await rowsOf('tabel5_config'))[0] || {};
        const cheie = args.p_cheie_noua ? [...crypto.getRandomValues(new Uint8Array(24))].map(b=>b.toString(16).padStart(2,'0')).join('') : cur.cheie;
        const url = args.p_url || cur.url;
        await write('tabel5_config', { kind:'update', payload:{ url, cheie, activ:!!(url && cheie), actualizat_la:new Date().toISOString() }, filters:[{ col:'id', op:'eq', val:true }] });
        return { data:cheie, error:null };
      }
      if(fn==='rezolva_jucator_tabel'){
        const row = (await rowsOf('tabel_jucatori')).find(r=>r.cheie===args.p_cheie);
        if(!row) return { data:null, error:{ message:'Numele nu mai există în lista tabelului' } };
        let pid = args.p_participant_id;
        if(!pid){
          const teams = (await rowsOf('echipe')).filter(e=>e.nume.toLowerCase()===String(row.echipa||'').toLowerCase()).sort((a,b)=>(a.sezon_id===SEZ5?-1:1));
          const [p] = await write('participanti', { kind:'insert', payload:{ nume:args.p_nume.trim(), prenume:args.p_prenume.trim(), echipa_id:teams[0]?.id||null, echipa_sync:teams[0]?.id||null, rating:row.rating, rating_sync:row.rating, rol_echipa:'jucător', statut:'activ', creat_din_tabel:true, freelancer:true } });
          pid = p.id;
        }
        await write('tabel_jucatori', { kind:'update', payload:{ participant_id:pid, status:args.p_participant_id ? 'confirmat' : 'nou' }, filters:[{ col:'cheie', op:'eq', val:args.p_cheie }] });
        return { data:pid, error:null };
      }
      if(['participanti_asistent','arbitri_asistent'].includes(fn) && !OFFLINE) return raw.rpc(fn, args);
      alert(`Mod test local: acțiunea „${fn}” nu se simulează și nu a fost trimisă.`);
      return { data:null, error:{ message:'test mode', code:'test_mode' } };
    } catch(e){ console.error('test mode rpc', fn, e); return { data:null, error:{ message:String(e?.message||e) } }; }
  }

  // ── the 5×5 sheet sync, run here against this browser's data ──
  async function sync5(body){
    try {
      const { runSync5 } = await import('./supabase/functions/_shared/sync5.js');
      const cfg = (await rowsOf('tabel5_config'))[0];
      let sheet;
      if(cfg?.url && cfg?.cheie){
        const res = await fetch(`${cfg.url}?cheie=${encodeURIComponent(cfg.cheie)}`, { redirect:'follow' });
        sheet = await res.json();
        if(sheet?.error) throw new Error('Tabel 5×5: ' + sheet.error);
      } else sheet = await (await fetch('_local/tabel5x5.json', { cache:'no-store' })).json();
      const data = await runSync5(client, sheet, { dry:!!body?.dryRun });
      return { data, error:null };
    } catch(e){ console.error('test mode sync5', e); return { data:null, error:{ message:String(e?.message||e) } }; }
  }

  window.installLocalTest = function(c){
    client = c;
    raw = { from:client.from.bind(client), rpc:client.rpc.bind(client) };
    c.from = t => builder(t);
    c.rpc = (fn, args) => rpc(fn, args);
    // supabase-js builds a new functions client on every access (a getter), so the property itself is replaced
    Object.defineProperty(c, 'functions', { configurable:true, value:{ invoke:(fn, opts) => {
      if(fn==='sheet5-sync') return sync5(opts?.body);
      alert(`Mod test local: funcția „${fn}” nu rulează în modul test.`);
      return Promise.resolve({ data:null, error:{ message:'test mode' } });
    } } });
    const storageFrom = c.storage.from.bind(c.storage);
    c.storage.from = bucket => { const s = storageFrom(bucket); for(const m of ['upload','update','remove','move','copy']) s[m] = async()=>{ alert('Mod test local: fișierele nu se încarcă.'); return { data:null, error:{ message:'test mode' } }; };
      if(OFFLINE) s.download = async()=>{   // no private files offline: a placeholder instead of the signature and stamp
        const cv = document.createElement('canvas'); cv.width = 600; cv.height = 300; const g = cv.getContext('2d'); g.strokeStyle = g.fillStyle = '#5577cc'; g.lineWidth = 4; g.strokeRect(20,20,560,260); g.font = 'bold 54px sans-serif'; g.fillText('TEST', 220, 170);
        return { data: await new Promise(ok=>cv.toBlob(ok,'image/png')), error:null }; };
      return s; };
  };
  window.localTestInfo = () => {
    const n = o => Object.values(o).reduce((s,x)=>s+(Array.isArray(x)?x.length:Object.keys(x).length), 0);
    return { inserted:n(ov.ins), changed:n(ov.upd), deleted:n(ov.del) };
  };
  window.localTestReset = () => { if(!confirm('Ștergeți toate modificările făcute în modul test (doar din acest browser)?')) return; ov = blank(); save(); location.reload(); };
  window.localTestSync5 = async (dry) => client.functions.invoke('sheet5-sync', { body:{ dryRun:!!dry } });
  window.LOCAL_TEST_SEASONS = { SEZ3, SEZ5 };

  // a banner on every page so a test copy is never mistaken for the real register
  function banner(){
    let el = document.getElementById('test-banner');
    if(!el){ el = document.createElement('div'); el.id = 'test-banner'; el.className = 'test-banner'; document.body.prepend(el); }
    const n = window.localTestInfo();
    el.innerHTML = `<span><b>MOD TEST LOCAL</b> · ${OFFLINE ? 'copie offline' : 'citește baza reală, nu scrie în ea'}${AZI ? ` · azi = ${AZI}` : ''} · în acest browser: ${n.inserted} adăugate, ${n.changed} modificate, ${n.deleted} șterse</span>
      <button class="btn-primary btn-sm" id="tb-import5">Importă din tabelul 5×5</button>
      <button class="btn-ghost btn-sm" onclick="localTestReset()">Resetează testul</button>`;
    el.querySelector('#tb-import5').onclick = async (ev) => {
      const b = ev.currentTarget; b.disabled = true; b.textContent = 'Se importă…';
      const { data, error } = await window.localTestSync5(false);
      if(error){ alert('Import 5×5 eșuat: ' + error.message); b.disabled = false; b.textContent = 'Importă din tabelul 5×5'; return; }
      console.log('import 5×5', data);
      alert(`Import 5×5 gata.\n${JSON.stringify(data?.stats || data, null, 1).slice(0, 900)}`);
      location.reload();
    };
  }
  window.addEventListener('bskt-test-change', ()=>{ if(document.getElementById('test-banner')) banner(); });
  document.addEventListener('DOMContentLoaded', banner);

})();
