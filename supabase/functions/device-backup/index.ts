import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

function bytesToBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function hmac(secret: string, value: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function validPassword(value: unknown): value is string {
  return typeof value === "string" && value.normalize("NFKC").length >= 12 && value.length <= 128;
}
function validOwner(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
}
async function rateLimit(db: any, serviceKey: string, req: Request) {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const ipHash = await hmac(serviceKey, `backup-ip:${forwarded}`);
  const { data } = await db.from("etf_backup_attempts").select("window_started_at,attempt_count").eq("ip_hash", ipHash).maybeSingle();
  const now = Date.now();
  const start = data?.window_started_at ? new Date(data.window_started_at).getTime() : 0;
  const count = start && now - start < 60 * 60 * 1000 ? Number(data.attempt_count) : 0;
  if (count >= 10) return false;
  await db.from("etf_backup_attempts").upsert({
    ip_hash: ipHash,
    window_started_at: count ? data.window_started_at : new Date().toISOString(),
    attempt_count: count + 1,
  }, { onConflict: "ip_hash" });
  return true;
}
function validatePayload(payload: any) {
  if (!payload || payload.version !== 1 || !Array.isArray(payload.monitors) || payload.monitors.length < 1 || payload.monitors.length > 30) return false;
  return payload.monitors.every((entry: any) => {
    const m = entry?.monitor;
    return m && /^[A-Z0-9._-]{1,24}$/.test(String(m.etf_symbol || "")) &&
      /^[A-Z0-9._ -]{1,32}$/.test(String(m.etf_exchange || "")) &&
      /^[A-Z]{3}$/.test(String(m.etf_currency || "")) &&
      Array.isArray(entry.levels) && entry.levels.length >= 1 && entry.levels.length <= 20 &&
      entry.levels.every((l: any) => Number.isFinite(Number(l.threshold_pct)) && Number(l.threshold_pct) >= 1 && Number(l.threshold_pct) <= 90);
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed." }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const db = createClient(url, serviceKey, { auth: { persistSession: false } });
    const body = await req.json();
    const action = String(body.action || "");
    if (action === "seed-demo") {
      if (!await rateLimit(db, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, req)) return reply({ error: "Príliš veľa pokusov. Skús to znova o hodinu." }, 429);
      const ownerId = body.owner_id;
      if (!validOwner(ownerId)) return reply({ error: "Chýba identifikátor zariadenia." }, 400);
      const { count, error: countError } = await db.from("etf_monitors").select("id", { count: "exact", head: true }).eq("owner_id", ownerId);
      if (countError) throw countError;
      if (Number(count) > 0) return reply({ error: "Testovací fond možno pridať iba do prázdneho zoznamu." }, 409);
      const now = new Date().toISOString();
      const { data: monitor, error: monitorError } = await db.from("etf_monitors").insert({
        owner_id: ownerId, etf_symbol: "SXR8", etf_exchange: "XETRA", etf_currency: "EUR",
        reference_symbol: "SPY", reference_exchange: "ARCX", reference_currency: "USD",
        current_price: 711.34, ath_price: 755, last_checked_at: now, market_open: false,
        data_status: "ok", last_eod_checked_at: now, eod_history_loaded_at: now, updated_at: now,
      }).select("id").single();
      if (monitorError) throw monitorError;
      const { data: reference } = await db.from("etf_market_reference").select("current_price,ath_price").eq("symbol", "SPY").maybeSingle();
      const refPrice = Number(reference?.current_price) || 0;
      const refAth = Number(reference?.ath_price) || 0;
      const drawdown = refPrice > 0 && refAth > 0 ? (1 - refPrice / refAth) * 100 : 0;
      const thresholds = [5, 10, 15, 20];
      const levels = thresholds.map((threshold_pct) => ({
        monitor_id: monitor.id, threshold_pct, triggered: drawdown >= threshold_pct,
        initialized: refPrice > 0 && refAth > 0, target_price: 755 * (1 - threshold_pct / 100),
      }));
      const { error: levelsError } = await db.from("etf_alert_levels").insert(levels);
      if (levelsError) {
        await db.from("etf_monitors").delete().eq("id", monitor.id).eq("owner_id", ownerId);
        throw levelsError;
      }
      return reply({ ok: true, demo: true });
    }

    const password = body.password;
    if (!validPassword(password)) return reply({ error: "Použi obnovovacie heslo s minimálne 12 znakmi." }, 400);
    const normalized = password.normalize("NFKC");
    const lookupHash = await hmac(serviceKey, `etf-alert-backup-v1:${normalized}`);

    if (action === "save") {
      const { salt, iv, ciphertext } = body;
      if (typeof salt !== "string" || salt.length > 100 || typeof iv !== "string" || iv.length > 100 ||
          typeof ciphertext !== "string" || ciphertext.length < 20 || ciphertext.length > 400000) {
        return reply({ error: "Záloha má neplatný formát alebo je príliš veľká." }, 400);
      }
      const { error } = await db.from("etf_backups").upsert({
        lookup_hash: lookupHash, salt, iv, ciphertext, updated_at: new Date().toISOString(),
      }, { onConflict: "lookup_hash" });
      if (error) throw error;
      return reply({ ok: true });
    }

    if (action === "save" || action === "load" || action === "restore") {
      if (!await rateLimit(db, serviceKey, req)) return reply({ error: "Príliš veľa pokusov. Skús to znova o hodinu." }, 429);
    }

    if (action === "load") {
      const { data, error } = await db.from("etf_backups").select("salt,iv,ciphertext,updated_at").eq("lookup_hash", lookupHash).maybeSingle();
      if (error) throw error;
      if (!data) return reply({ error: "Záloha sa nenašla. Skontroluj obnovovacie heslo." }, 404);
      return reply({ ok: true, backup: data });
    }

    if (action === "restore") {
      const ownerId = body.owner_id;
      const payload = body.payload;
      if (!validOwner(ownerId)) return reply({ error: "Chýba identifikátor zariadenia." }, 400);
      if (!validatePayload(payload)) return reply({ error: "Obsah zálohy je neplatný." }, 400);
      const { data: backup, error: backupError } = await db.from("etf_backups").select("lookup_hash").eq("lookup_hash", lookupHash).maybeSingle();
      if (backupError) throw backupError;
      if (!backup) return reply({ error: "Záloha sa nenašla. Skontroluj obnovovacie heslo." }, 404);
      const { count, error: existingError } = await db.from("etf_monitors").select("id", { count: "exact", head: true }).eq("owner_id", ownerId);
      if (existingError) throw existingError;
      if (Number(count) > 0) return reply({ error: "V tomto zariadení už máš uložené fondy. Obnova ich neprepísala." }, 409);

      const insertedIds: string[] = [];
      try {
        for (const entry of payload.monitors) {
          const m = entry.monitor;
          const row = {
            owner_id: ownerId,
            etf_symbol: m.etf_symbol,
            etf_exchange: m.etf_exchange,
            etf_currency: m.etf_currency,
            reference_symbol: m.reference_symbol || "SPY",
            reference_exchange: m.reference_exchange || "ARCX",
            reference_currency: m.reference_currency || "USD",
            current_price: m.current_price ?? null,
            ath_price: m.ath_price ?? null,
            last_checked_at: m.last_checked_at ?? null,
            market_open: Boolean(m.market_open),
            data_status: m.data_status || "pending",
            last_error: m.last_error ?? null,
            last_eod_checked_at: m.last_eod_checked_at ?? null,
            eod_history_loaded_at: m.eod_history_loaded_at ?? null,
            eod_last_error: m.eod_last_error ?? null,
            new_ath_at: m.new_ath_at ?? null,
            updated_at: new Date().toISOString(),
          };
          const { data: inserted, error: insertError } = await db.from("etf_monitors").insert(row).select("id").single();
          if (insertError) throw insertError;
          insertedIds.push(inserted.id);
          const levelRows = entry.levels.map((level: any) => ({
            monitor_id: inserted.id,
            threshold_pct: Number(level.threshold_pct),
            triggered: Boolean(level.triggered),
            triggered_at: level.triggered_at ?? null,
            target_price: level.target_price ?? null,
            initialized: level.initialized !== false,
          }));
          const { error: levelsError } = await db.from("etf_alert_levels").insert(levelRows);
          if (levelsError) throw levelsError;
        }
      } catch (error) {
        if (insertedIds.length) {
          await db.from("etf_alert_levels").delete().in("monitor_id", insertedIds);
          await db.from("etf_monitors").delete().in("id", insertedIds).eq("owner_id", ownerId);
        }
        throw error;
      }
      return reply({ ok: true, restored: insertedIds.length });
    }

    return reply({ error: "Neznáma operácia." }, 400);
  } catch (error) {
    console.error("device-backup failed", error);
    return reply({ error: error instanceof Error ? error.message : "Operácia zálohy zlyhala." }, 500);
  }
});