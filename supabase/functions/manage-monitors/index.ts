import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};
const reply = (data: unknown, status=200) =>
  new Response(JSON.stringify(data), {status, headers:{...cors,"Content-Type":"application/json"}});

function referenceFor(symbol: string) {
  const base = symbol.toUpperCase().split(".")[0];
  const mapping: Record<string,{symbol:string;exchange:string;currency:string}> = {
    SXR8:{symbol:"SPY",exchange:"ARCX",currency:"USD"},
    EQQQ:{symbol:"QQQ",exchange:"XNMS",currency:"USD"},
    EUNL:{symbol:"URTH",exchange:"ARCX",currency:"USD"},
  };
  return mapping[base] ?? {symbol:"SPY",exchange:"ARCX",currency:"USD"};
}

function eodExchange(exchange: string) {
  const value = exchange.toUpperCase();
  if (value === "XETR" || value === "XETRA") return "XETRA";
  return value;
}

async function loadEodHistory(symbol: string, exchange: string, token: string) {
  const reserved = await fetch("https://ghfahidtliqrycizzdlm.supabase.co/rest/v1/rpc/reserve_eodhd_call", {
    method: "POST",
    headers: {
      "apikey": Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  if (!reserved.ok || await reserved.json() !== true) throw new Error("Denný limit EODHD je vyčerpaný. Skús pridanie zajtra.");
  const end = new Date();
  const start = new Date(end.getTime() - 365 * 86400000);
  const date = (d: Date) => d.toISOString().slice(0, 10);
  const url = new URL(`https://eodhd.com/api/eod/${symbol}.${exchange}`);
  url.searchParams.set("api_token", token);
  url.searchParams.set("fmt", "json");
  url.searchParams.set("period", "d");
  url.searchParams.set("from", date(start));
  url.searchParams.set("to", date(end));
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok || !Array.isArray(data) || data.length === 0) {
    throw new Error(data?.message ?? "EODHD nevrátil historické dáta pre tento ticker a burzu.");
  }
  const rows = data.filter((row: { high?: number|string; close?: number|string }) =>
    Number.isFinite(Number(row.high)) && Number(row.high) > 0 &&
    Number.isFinite(Number(row.close)) && Number(row.close) > 0
  );
  if (!rows.length) throw new Error("Historické dáta neobsahujú platné ceny.");
  const ath = Math.max(...rows.map((row: {high:number|string}) => Number(row.high)));
  rows.sort((a: {date:string}, b: {date:string}) => a.date.localeCompare(b.date));
  const latest = rows[rows.length - 1];
  return { ath, close: Number(latest.close), date: latest.date };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", {headers:cors});
  if (!["GET","POST","PATCH","DELETE"].includes(req.method)) return reply({error:"Method not allowed"},405);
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
      const {data:references, error:referenceError}=await db.from("etf_market_reference").select("*").order("id");
      if(referenceError) throw referenceError;
      const reference=references?.find((item:any)=>item.symbol==="SPY")??null;
      const drawdownPct=reference?.current_price && reference?.ath_price
        ? (1-Number(reference.current_price)/Number(reference.ath_price))*100 : null;
      const referenceList=(references??[]).map((item:any)=>({
        ...item,
        drawdown_pct:item.current_price && item.ath_price
          ? (1-Number(item.current_price)/Number(item.ath_price))*100 : null,
      }));
      return reply({monitors:monitors??[],levels:levels??[],reference:reference?{...reference,drawdown_pct:drawdownPct}:null,references:referenceList});
    }
    const body=await req.json();
    const id=typeof body.id==="string"?body.id:null;
    const ownerId=typeof body.owner_id==="string"?body.owner_id:"";
    if(!/^[0-9a-f-]{36}$/i.test(ownerId)) return reply({error:"Chýba identifikátor zariadenia."},400);
    if(req.method==="PATCH") {
      if(!id) return reply({error:"Chýba ID fondu."},400);
      const thresholds=[...new Set((Array.isArray(body.thresholds)?body.thresholds:[])
        .map(Number).filter((n)=>Number.isFinite(n)&&n>=1&&n<=90))].sort((a,b)=>a-b);
      if(!thresholds.length) return reply({error:"Vyber aspoň jednu hranicu upozornenia."},400);
      const {data:owned,error:ownedError}=await db.from("etf_monitors").select("id,ath_price,reference_symbol").eq("id",id).eq("owner_id",ownerId).maybeSingle();
      if(ownedError) throw ownedError;
      if(!owned) return reply({error:"Fond sa nenašiel v tomto zariadení."},404);
      const {error:deleteError}=await db.from("etf_alert_levels").delete().eq("monitor_id",id);
      if(deleteError) throw deleteError;
      const ath=Number(owned.ath_price)||0;
      const {data:refState,error:refStateError}=await db.from("etf_market_reference").select("current_price,ath_price").eq("symbol",owned.reference_symbol).maybeSingle();
      if(refStateError) throw refStateError;
      const refPrice=Number(refState?.current_price)||0,refAth=Number(refState?.ath_price)||0;
      const currentDrawdown=refPrice>0&&refAth>0?(1-refPrice/refAth)*100:0;
      const rows=thresholds.map((threshold_pct)=>({monitor_id:id,threshold_pct,triggered:currentDrawdown>=threshold_pct,initialized:refPrice>0&&refAth>0,target_price:ath>0?ath*(1-threshold_pct/100):null}));
      const {data:updatedLevels,error:insertError}=await db.from("etf_alert_levels").insert(rows).select("*");
      if(insertError) throw insertError;
      return reply({ok:true,levels:updatedLevels});
    }
    if(req.method==="DELETE"){
      if(!id) return reply({error:"Chýba ID fondu."},400);
      const {data:owned,error:ownedError}=await db.from("etf_monitors").select("id").eq("id",id).eq("owner_id",ownerId).maybeSingle();
      if(ownedError) throw ownedError;
      if(!owned) return reply({error:"Fond sa nenašiel v tomto zariadení."},404);
      const {error:levelError}=await db.from("etf_alert_levels").delete().eq("monitor_id",id);
      if(levelError) throw levelError;
      const {data:removed,error:removeReadError}=await db.from("etf_monitors").select("reference_symbol").eq("id",id).eq("owner_id",ownerId).single();
      if(removeReadError) throw removeReadError;
      const {error}=await db.from("etf_monitors").delete().eq("id",id).eq("owner_id",ownerId);
      if(error) throw error;
      const {count:remaining,error:remainingError}=await db.from("etf_monitors").select("id",{count:"exact",head:true}).eq("reference_symbol",removed.reference_symbol);
      if(remainingError) throw remainingError;
      if(!remaining) {
        const {error:referenceDeleteError}=await db.from("etf_market_reference").delete().eq("symbol",removed.reference_symbol);
        if(referenceDeleteError) throw referenceDeleteError;
      }
      return reply({ok:true});
    }
    const symbol=String(body.symbol??"").trim().toUpperCase();
    const exchange=String(body.exchange??"").trim().toUpperCase();
    const currency=String(body.currency??"").trim().toUpperCase();
    const thresholds=[...new Set((Array.isArray(body.thresholds)?body.thresholds:[])
      .map(Number).filter((n)=>Number.isFinite(n)&&n>=1&&n<=90))].sort((a,b)=>a-b);
    if(!/^[A-Z0-9._-]{1,24}$/.test(symbol)||!/^[A-Z0-9._ -]{1,32}$/.test(exchange)||!/^[A-Z]{3}$/.test(currency)||!thresholds.length)
      return reply({error:"Skontroluj ticker, burzu, menu a aspoň jednu hranicu."},400);
    const {data:existing,error:findError}=await db.from("etf_monitors").select("id")
      .eq("etf_symbol",symbol).eq("etf_exchange",exchange).eq("owner_id",ownerId).maybeSingle();
    if(findError) throw findError;
    if(existing) return reply({error:"Tento fond už v zozname máš."},409);
    const eodToken=Deno.env.get("EODHD_API_TOKEN");
    const eodEx=eodExchange(exchange);
    const now=new Date().toISOString();
    let history:any=null;
    const {data:storedAth,error:athReadError}=await db.from("etf_fund_ath").select("*").eq("symbol",symbol).eq("exchange",exchange).maybeSingle();
    if(athReadError) throw athReadError;
    if(storedAth) {
      history={close:Number(storedAth.current_price),ath:Number(storedAth.ath_price),date:storedAth.updated_at.slice(0,10)};
    } else {
      if(!eodToken) return reply({error:"V Supabase ešte nie je nastavený EODHD_API_TOKEN."},503);
      history=await loadEodHistory(symbol,eodEx,eodToken);
      const {error:athInsertError}=await db.from("etf_fund_ath").upsert({
        symbol,exchange,currency,current_price:history.close,ath_price:history.ath,updated_at:now,
      },{onConflict:"symbol,exchange"});
      if(athInsertError) throw athInsertError;
    }
    const reference=referenceFor(symbol);
    const {error:referenceSeedError}=await db.from("etf_market_reference").upsert({
      id:reference.symbol==="SPY"?1:reference.symbol==="QQQ"?2:3,
      symbol:reference.symbol,exchange:reference.exchange,currency:reference.currency,data_status:"pending",
    },{onConflict:"symbol"});
    if(referenceSeedError) throw referenceSeedError;
    const {data:monitor,error}=await db.from("etf_monitors").insert({
      owner_id:ownerId,etf_symbol:symbol,etf_exchange:exchange,etf_currency:currency,
      reference_symbol:reference.symbol,reference_exchange:reference.exchange,reference_currency:reference.currency,
      current_price:history.close,ath_price:history.ath,data_status:"ok",
      last_checked_at:now,last_eod_checked_at:now,eod_history_loaded_at:now,
      market_open:false,
    }).select("*").single();
    if(error) throw error;
    const {data:initialReference,error:initialReferenceError}=await db.from("etf_market_reference").select("current_price,ath_price").eq("symbol",reference.symbol).maybeSingle();
    if(initialReferenceError) throw initialReferenceError;
    const initialPrice=Number(initialReference?.current_price)||0,initialAth=Number(initialReference?.ath_price)||0;
    const initialDrawdown=initialPrice>0&&initialAth>0?(1-initialPrice/initialAth)*100:0;
    const rows=thresholds.map((threshold_pct)=>({monitor_id:monitor.id,threshold_pct,triggered:initialDrawdown>=threshold_pct,initialized:initialPrice>0&&initialAth>0,target_price:history.ath*(1-threshold_pct/100)}));
    const {data:createdLevels,error:insertError}=await db.from("etf_alert_levels").insert(rows).select("*");
    if(insertError) {
      await db.from("etf_monitors").delete().eq("id",monitor.id);
      throw insertError;
    }
    const {data:referenceSnapshot,error:referenceSnapshotError}=await db.from("etf_market_reference").select("symbol,current_price,ath_price,last_checked_at").eq("symbol",reference.symbol).maybeSingle();
    if(referenceSnapshotError) throw referenceSnapshotError;
    const referencePrice=Number(referenceSnapshot?.current_price)||0;
    const referenceAth=Number(referenceSnapshot?.ath_price)||0;
    const referenceDrawdown=referencePrice>0&&referenceAth>0?(1-referencePrice/referenceAth)*100:null;
    return reply({ok:true,monitor,levels:createdLevels,history:{date:history.date,ath:history.ath,close:history.close},reference:referenceSnapshot?{...referenceSnapshot,drawdown_pct:referenceDrawdown}:null},201);
  } catch(error) {
    console.error("manage-monitors failed",error);
    return reply({error:error instanceof Error?error.message:"Nepodarilo sa uložiť nastavenie."},500);
  }
});