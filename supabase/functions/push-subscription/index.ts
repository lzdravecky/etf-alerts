import { createClient } from "npm:@supabase/supabase-js@2";

const VAPID_PUBLIC_KEY = "BBeYgeUAbxF3jlZSiLg_vfHcKyVVD-BRruRG56hFv5FSbQpPoMnvY_fTbhYdH_gLsL0PdXgVQBfXcehkAxDqIMs";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (!["GET", "POST", "DELETE"].includes(req.method)) return json({ error: "Method not allowed" }, 405);

  if (req.method === "GET") return json({ publicKey: VAPID_PUBLIC_KEY });

  try {
    const url = Deno.env.get("SUPABASE_URL");
    const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !secret) return json({ error: "Backend credentials are unavailable." }, 500);
    const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });

    const body = await req.json();
    const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
    const ownerId = typeof body?.owner_id === "string" ? body.owner_id : "";
    if (!/^[0-9a-f-]{36}$/i.test(ownerId)) return json({ error: "Missing device identifier." }, 400);
    if (!endpoint.startsWith("https://")) return json({ error: "Invalid push endpoint." }, 400);

    if (req.method === "POST") {
      const p256dh = body?.keys?.p256dh;
      const auth = body?.keys?.auth;
      if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100) {
        return json({ error: "Invalid push subscription keys." }, 400);
      }
      const { error } = await admin.from("etf_push_subscriptions").upsert(
        { endpoint, owner_id: ownerId, p256dh, auth, updated_at: new Date().toISOString() },
        { onConflict: "endpoint" },
      );
      if (error) throw error;
      return json({ ok: true });
    }

    const { error } = await admin.from("etf_push_subscriptions").delete().eq("endpoint", endpoint).eq("owner_id", ownerId);
    if (error) throw error;
    return json({ ok: true });
  } catch (error) {
    console.error("push-subscription failed", error);
    return json({ error: error instanceof Error ? error.message : "Subscription request failed." }, 500);
  }
});