import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const VAPID_PUBLIC_KEY = "BBeYgeUAbxF3jlZSiLg_vfHcKyVVD-BRruRG56hFv5FSbQpPoMnvY_fTbhYdH_gLsL0PdXgVQBfXcehkAxDqIMs";
const APP_URL = "https://lzdravecky.github.io/etf-alerts/";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function isUsSession(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const weekday = get("weekday");
  const minuteOfDay = Number(get("hour")) * 60 + Number(get("minute"));
  return ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(weekday) &&
    minuteOfDay >= 570 && minuteOfDay < 960;
}

async function sendPushAlerts(admin: ReturnType<typeof createClient>, newlyTriggered: number[], currentPrice: number) {
  if (!newlyTriggered.length) return { sent: 0, failed: 0 };
  const { data: privateKey, error: keyError } = await admin.rpc("get_etf_vapid_private_key");
  if (keyError || !privateKey) throw new Error("VAPID private key is unavailable.");

  const { data: subscriptions, error: subscriptionError } = await admin
    .from("etf_push_subscriptions")
    .select("id, endpoint, p256dh, auth");
  if (subscriptionError) throw subscriptionError;
  if (!subscriptions?.length) return { sent: 0, failed: 0 };

  webpush.setVapidDetails(APP_URL, VAPID_PUBLIC_KEY, privateKey);
  let sent = 0;
  let failed = 0;
  for (const threshold of newlyTriggered) {
    const payload = JSON.stringify({
      title: `ETF Alert · pokles −${threshold} %`,
      body: `Referenčný symbol SPY dosiahol poklesovú hranicu −${threshold} %. Aktuálna cena: $${currentPrice.toFixed(2)}.`,
      url: APP_URL,
    });
    for (const subscription of subscriptions) {
      try {
        await webpush.sendNotification({
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        }, payload, { TTL: 3600 });
        sent++;
      } catch (error) {
        failed++;
        const statusCode = (error as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await admin.from("etf_push_subscriptions").delete().eq("id", subscription.id);
        } else {
          console.error("Push delivery failed", statusCode ?? "unknown", error);
        }
      }
    }
  }
  return { sent, failed };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) return json({ ok: false, error: "Backend credentials are unavailable." }, 500);

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const cronToken = req.headers.get("x-etf-alert-cron") ?? "";
    const { data: authorized, error: authError } = await admin.rpc("verify_etf_cron_secret", { p_token: cronToken });
    if (authError || authorized !== true) return json({ ok: false, error: "Unauthorized" }, 401);

    const { data: monitor, error: monitorError } = await admin
      .from("etf_monitors")
      .select("id, reference_symbol, ath_price")
      .eq("etf_symbol", "SXR8.DE")
      .single();
    if (monitorError) throw monitorError;

    const apiKey = Deno.env.get("TWELVE_DATA_API_KEY");
    if (!apiKey) {
      await admin.from("etf_monitors").update({
        data_status: "missing_api_key",
        last_error: "Chýba Twelve Data API kľúč. Pridaj TWELVE_DATA_API_KEY do Edge Function Secrets.",
        last_checked_at: new Date().toISOString(),
        market_open: isUsSession(),
        updated_at: new Date().toISOString(),
      }).eq("id", monitor.id);
      return json({ ok: false, code: "MISSING_API_KEY" });
    }

    const quoteUrl = new URL("https://api.twelvedata.com/quote");
    quoteUrl.searchParams.set("symbol", monitor.reference_symbol);
    quoteUrl.searchParams.set("apikey", apiKey);
    const quoteResponse = await fetch(quoteUrl);
    const quote = await quoteResponse.json();
    if (!quoteResponse.ok || quote.status === "error" || quote.code) {
      throw new Error(quote.message ?? "Twelve Data quote request failed.");
    }

    const currentPrice = Number(quote.price ?? quote.close);
    const sessionHigh = Number(quote.high ?? currentPrice);
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) throw new Error("Twelve Data nevrátil platnú cenu SPY.");

    let athPrice = Number(monitor.ath_price);
    if (!Number.isFinite(athPrice) || athPrice <= 0) {
      const historyUrl = new URL("https://api.twelvedata.com/time_series");
      historyUrl.searchParams.set("symbol", monitor.reference_symbol);
      historyUrl.searchParams.set("interval", "1day");
      historyUrl.searchParams.set("outputsize", "5000");
      historyUrl.searchParams.set("order", "ASC");
      historyUrl.searchParams.set("apikey", apiKey);
      const historyResponse = await fetch(historyUrl);
      const history = await historyResponse.json();
      if (!historyResponse.ok || history.status === "error" || !Array.isArray(history.values)) {
        throw new Error(history.message ?? "Nepodarilo sa načítať historické maximum SPY.");
      }
      athPrice = Math.max(...history.values.map((row: { high: string }) => Number(row.high)).filter(Number.isFinite));
    }

    const nextAth = Math.max(athPrice, sessionHigh, currentPrice);
    const newAth = nextAth > athPrice;
    const checkedAt = new Date().toISOString();
    const marketOpen = typeof quote.is_market_open === "boolean"
      ? quote.is_market_open
      : isUsSession();

    const { data: levels, error: levelsError } = await admin
      .from("etf_alert_levels")
      .select("id, threshold_pct, triggered")
      .eq("monitor_id", monitor.id);
    if (levelsError) throw levelsError;

    const { error: updateError } = await admin.from("etf_monitors").update({
      ath_price: nextAth,
      current_price: currentPrice,
      last_checked_at: checkedAt,
      market_open: marketOpen,
      data_status: "ok",
      last_error: null,
      updated_at: checkedAt,
    }).eq("id", monitor.id);
    if (updateError) throw updateError;

    const newlyTriggered: number[] = [];
    for (const level of levels ?? []) {
      const threshold = Number(level.threshold_pct);
      const targetPrice = nextAth * (1 - threshold / 100);
      const crossed = currentPrice <= targetPrice;
      const triggered = newAth ? crossed : Boolean(level.triggered) || crossed;
      const newlyCrossed = !Boolean(level.triggered) && triggered;
      const { error } = await admin.from("etf_alert_levels").update({
        target_price: targetPrice,
        triggered,
        triggered_at: triggered
          ? (newAth || !level.triggered ? checkedAt : undefined)
          : null,
      }).eq("id", level.id);
      if (error) throw error;
      if (newlyCrossed) newlyTriggered.push(threshold);
    }

    const { error: historyError } = await admin.from("etf_price_history").insert({
      monitor_id: monitor.id,
      symbol: monitor.reference_symbol,
      price: currentPrice,
      price_at: checkedAt,
      source: "twelve_data",
    });
    if (historyError) throw historyError;

    let push = { sent: 0, failed: 0 };
    if (newlyTriggered.length) {
      try {
        push = await sendPushAlerts(admin, newlyTriggered, currentPrice);
      } catch (error) {
        console.error("Push alert dispatch failed", error);
      }
    }

    return json({
      ok: true,
      current_price: currentPrice,
      ath_price: nextAth,
      new_ath: newAth,
      market_open: marketOpen,
      checked_at: checkedAt,
      newly_triggered: newlyTriggered,
      push,
    });
  } catch (error) {
    console.error("market-check failed", error);
    return json({ ok: false, error: error instanceof Error ? error.message : "Market check failed." }, 500);
  }
});