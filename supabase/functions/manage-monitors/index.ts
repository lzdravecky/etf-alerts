import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
};
const reply = (data: unknown, status=200) =>
  new Response(JSON.stringify(data), {status, headers:{...cors,"Content-Type":"application/json"}});

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers:cors});
  if (!["GET","POST","DELETE"].includes(req.method)) return reply({error:"Method not allowed"},405);
  try {
    const url=Deno.env.get("SUPABASE_URL")!;
    const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const db=createClient(url,key,{auth:{persistSession:false}});
    if(req.method==="GET"){
      const ownerId=new URL(req.url).searchParams.get("owner_id")??"";
      if(!/^[0-9a-f-]{36}$/i.test(ownerId)) return reply({error:"Chýba identifikátor zariadenia."},400);
      const {data:monitors,error}=await db.from("etf_monitors").select("*").eq("owner_id",ownerId).order("created_at");
      if(error) throw error;
      const ids=(monitors??[]).map((m)=>m.id);
      const {data:levels,error:levelError}=ids.length
        ? await db.from("etf_alert_levels").select("*").in("monitor_id",ids).order("threshold_pct")
        : {data:[],error:null};
      if(levelError) throw levelError;
      return reply({monitors:monitors??[],levels:levels??[]});
    }
    const body=await req.json();
    const id=typeof body.id==="string"?body.id:null;
    const ownerId=typeof body.owner_id==="string"?body.owner_id:"";
    if(!/^[0-9a-f-]{36}$/i.test(ownerId)) return reply({error:"Chýba identifikátor zariadenia."},400);
    if(req.method==="DELETE"){
      if(!id) return reply({error:"Chýba ID fondu."},400);
      const {data:owned,error:ownedError}=await db.from("etf_monitors").select("id").eq("id",id).eq("owner_id",ownerId).maybeSingle();
      if(ownedError) throw ownedError;
      if(!owned) return reply({error:"Fond sa nenašiel v tomto zariadení."},404);
      const {error:levelError}=await db.from("etf_alert_levels").delete().eq("monitor_id",id);
      if(levelError) throw levelError;
      const {error}=await db.from("etf_monitors").delete().eq("id",id).eq("owner_id",ownerId);
      if(error) throw error;
      return reply({ok:true});
    }
    const symbol=String(body.symbol??"").trim().toUpperCase();
    const exchange=String(body.exchange??"").trim().toUpperCase();
    const currency=String(body.currency??"").trim().toUpperCase();
    const thresholds=[...new Set((Array.isArray(body.thresholds)?body.thresholds:[])
      .map(Number).filter((n)=>Number.isFinite(n)&&n>=1&&n<=90))].sort((a,b)=>a-b);
    if(!/^[A-Z0-9._-]{1,24}$/.test(symbol)||!/^[A-Z0-9._ -]{1,32}$/.test(exchange)||!/^[A-Z]{3}$/.test(currency)||!thresholds.length)
      return reply({error:"Skontroluj ticker, burzu, menu a aspoň jednu hranicu."},400);
    const apiKey=Deno.env.get("TWELVE_DATA_API_KEY");
    if(!apiKey) return reply({error:"Chýba dátový API kľúč."},503);
    const quoteUrl=new URL("https://api.twelvedata.com/quote");
    quoteUrl.searchParams.set("symbol",symbol);
    quoteUrl.searchParams.set("mic_code",exchange);
    quoteUrl.searchParams.set("apikey",apiKey);
    const quoteResponse=await fetch(quoteUrl);
    const quote=await quoteResponse.json();
    if(!quoteResponse.ok||quote.status==="error"||quote.code||!Number(quote.price??quote.close))
      return reply({error:quote.message??"Fond sa nepodarilo nájsť u dátového poskytovateľa. Skontroluj ticker a burzu."},422);
    const {data:existing,error:findError}=await db.from("etf_monitors").select("id")
      .eq("etf_symbol",symbol).eq("etf_exchange",exchange).eq("owner_id",ownerId).maybeSingle();
    if(findError) throw findError;
    if(existing) return reply({error:"Tento fond už v zozname máš."},409);
    const {data:monitor,error}=await db.from("etf_monitors").insert({
      owner_id:ownerId,etf_symbol:symbol,etf_exchange:exchange,etf_currency:currency,
      reference_symbol:symbol,reference_exchange:exchange,reference_currency:currency,
      current_price:Number(quote.price??quote.close),data_status:"pending",
      market_open:quote.is_market_open===true,
    }).select("*").single();
    if(error) throw error;
    const rows=thresholds.map((threshold_pct)=>({monitor_id:monitor.id,threshold_pct,triggered:false}));
    const {data:createdLevels,error:insertError}=await db.from("etf_alert_levels").insert(rows).select("*");
    if(insertError) {
      await db.from("etf_monitors").delete().eq("id",monitor.id);
      throw insertError;
    }
    return reply({ok:true,monitor,levels:createdLevels},201);
  } catch(error) {
    console.error("manage-monitors failed",error);
    return reply({error:error instanceof Error?error.message:"Nepodarilo sa uložiť nastavenie."},500);
  }
});