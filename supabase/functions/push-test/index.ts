import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const VAPID_PUBLIC_KEY = "BBeYgeUAbxF3jlZSiLg_vfHcKyVVD-BRruRG56hFv5FSbQpPoMnvY_fTbhYdH_gLsL0PdXgVQBfXcehkAxDqIMs";
const APP_URL = "https://lzdravecky.github.io/etf-alerts/";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  try {
    const testSecret = Deno.env.get("ETF_PUSH_TEST_SECRET");
    const suppliedSecret = req.headers.get("x-etf-push-test-secret");
    if (!testSecret || suppliedSecret !== testSecret) {
      return json({ ok: false, error: "Unauthorized" }, 401);
    }

    const { owner_id, scenario } = await req.json();
    if (typeof owner_id !== "string" || !/^[0-9a-f-]{36}$/i.test(owner_id)) {
      return json({ ok: false, error: "A valid owner_id is required." }, 400);
    }
    if (!["qqq_drawdown_5", "new_ath", "both"].includes(scenario)) {
      return json({ ok: false, error: "Unsupported scenario." }, 400);
    }

    const url = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !serviceKey) return json({ ok: false, error: "Backend configuration missing." }, 500);

    const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: privateKey, error: keyError } = await db.rpc("get_etf_vapid_private_key");
    if (keyError || !privateKey) throw new Error("VAPID private key unavailable.");

    const { data: subscriptions, error: subscriptionError } = await db
      .from("etf_push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .eq("owner_id", owner_id);
    if (subscriptionError) throw subscriptionError;
    if (!subscriptions?.length) return json({ ok: false, error: "No push subscription found for this device." }, 404);

    webpush.setVapidDetails(APP_URL, VAPID_PUBLIC_KEY, privateKey);

    // Pure simulation: mirrors the threshold comparison without reading or writing market data.
    const simulatedDrawdownPct = 5;
    const thresholdPct = 5;
    const drawdownTriggered = simulatedDrawdownPct >= thresholdPct;
    const notifications = [
      ...(scenario === "qqq_drawdown_5" || scenario === "both") && drawdownTriggered
        ? [{
            title: "ETF Alert · EQQQ −5% (TEST)",
            body: "SIMULÁCIA: referenčný QQQ je 5,00 % pod ATH. Test prahu poklesu 5 %.",
          }]
        : [],
      ...(scenario === "new_ath" || scenario === "both")
        ? [{
            title: "ETF Alert · Nové ATH SXR8 (TEST)",
            body: "SIMULÁCIA: SXR8 dosiahol nové historické maximum. Test upozornenia na nové ATH.",
          }]
        : [],
    ];

    let sent = 0;
    let failed = 0;
    for (const sub of subscriptions) {
      for (const notification of notifications) {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            JSON.stringify({ ...notification, url: APP_URL }),
            { TTL: 300 },
          );
          sent++;
        } catch (error) {
          failed++;
          const status = (error as { statusCode?: number })?.statusCode;
          if (status === 404 || status === 410) {
            await db.from("etf_push_subscriptions").delete().eq("id", sub.id);
          } else {
            console.error("test push delivery failed", status, error);
          }
        }
      }
    }

    return json({
      ok: failed === 0,
      simulated: { scenario, reference: "QQQ", drawdown_pct: simulatedDrawdownPct, threshold_pct: thresholdPct },
      subscriptions: subscriptions.length,
      notifications: notifications.length,
      sent,
      failed,
      databaseChanged: false,
      marketApiCalls: 0,
    });
  } catch (error) {
    console.error("push-test failed", error);
    return json({ ok: false, error: error instanceof Error ? error.message : "Push test failed." }, 500);
  }
});
