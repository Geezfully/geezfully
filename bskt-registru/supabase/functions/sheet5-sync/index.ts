// BSKT Registru — sync with the 5×5 Google Sheet (migration 20261220120000_sezon_5x5).
// Source: the sheet's Apps Script web app (supabase/apps-script/bskt-registru-sync-5x5.gs), URL + key in tabel5_config.
// Auth: x-cron-secret (pg_cron) or a signed-in full admin. Body: { dryRun?: boolean } — dryRun reports without writing.
// The rules live in ../_shared/sync5.js, which the local test mode (test-local.js) runs in the browser as well.
// It only reads the sheet: the Apps Script answers GET requests and has no write path.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { runSync5 } from "../_shared/sync5.js";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  const db: SupabaseClient = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  const cronSecret = (await db.rpc("get_secret", { p_name: "cron_secret" })).data as string | null;
  const viaCron = !!cronSecret && req.headers.get("x-cron-secret") === cronSecret;
  if (!viaCron) {
    const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
    const { data: u } = token ? await db.auth.getUser(token) : { data: null };
    const { data: a } = u?.user ? await db.from("administratori").select("rol").eq("id", u.user.id).maybeSingle() : { data: null };
    if (a?.rol !== "admin") return json({ error: "unauthorized" }, 401);
  }
  // force: apply big changes from the scheduled call too (used once by hand to repair; the cron job never sends it)
  const body = await req.json().catch(() => ({})) as { dryRun?: boolean; force?: boolean };

  try {
    const { data: cfg } = await db.from("tabel5_config").select("url,cheie,activ").maybeSingle();
    if (!cfg?.url || !cfg?.cheie) return json({ error: "not_configured" }, 400);
    if (viaCron && !cfg.activ) return json({ skipped: "inactive" });
    const res = await fetch(`${cfg.url}?cheie=${encodeURIComponent(cfg.cheie)}`, { redirect: "follow" });
    if (!res.ok) throw new Error(`Tabel 5×5: HTTP ${res.status}`);
    const sheet = await res.json().catch(() => null);
    if (!sheet || sheet.error) throw new Error(`Tabel 5×5: ${sheet?.error ?? "răspuns invalid"}`);
    if (sheet.format !== "5x5") throw new Error("Tabel 5×5: linkul nu este al tabelului 5×5");
    // The scheduled run never applies big changes on its own: it first simulates, and stops when the sheet would swap
    // teams in existing games, remove more than 2 scores or create new teams. An admin's "Sincronizează" applies them.
    if (viaCron && body.dryRun !== true && body.force !== true) {
      const pre = await runSync5(db, sheet, { dry: true });
      const why = [];
      if (pre.rezumat.echipe_schimbate > 0) why.push(`${pre.rezumat.echipe_schimbate} meciuri și-ar schimba echipele`);
      if (pre.rezumat.scoruri_sterse > 2) why.push(`${pre.rezumat.scoruri_sterse} meciuri și-ar pierde scorul`);
      if (pre.echipe_noi.length) why.push(`echipe noi: ${pre.echipe_noi.join(", ")}`);
      if (why.length) {
        const msg = `Sincronizarea automată s-a oprit: ${why.join("; ")}. Verificați tabelul, apoi Simulează și Sincronizează din aplicație.`;
        await db.from("sync_rezultate").insert({ complet: false, ok: false, sursa: "tabel5", eroare: msg, detalii: { ...pre, oprit: true } });
        return json({ error: msg }, 409);
      }
    }
    return json(await runSync5(db, sheet, { dry: body.dryRun === true }));
  } catch (e) {
    const msg = e instanceof Error ? e.message : ((e as { message?: string })?.message ?? JSON.stringify(e));
    if (body.dryRun !== true) await db.from("sync_rezultate").insert({ complet: false, ok: false, sursa: "tabel5", eroare: msg, detalii: {} });
    return json({ error: msg }, 500);
  }
});
