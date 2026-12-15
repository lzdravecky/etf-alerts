import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import webpush from "npm:web-push@3.6.7";

const VAPID_PUBLIC_KEY = "BBeYgeUAbxF3jlZSiLg_vfHcKyVVD-BRruRG56hFv5FSbQpPoMnvY_fTbhYdH_gLsL0PdXgVQBfXcehkAxDqIMs";
const APP_URL = "https://lzdravecky.github.io/etf-alerts/";
const json = (body: unknown, status=200) =>
  new Response(JSON.stringify(body), {status,headers:{"Content-Type":"application/json"}});

function marketSession(exchange: "XETR"|"XNYS", now=new Date()) {
  const zone = exchange === "XETR" ? "Europe/Berlin" : "America/New_York";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone:zone,weekday:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23",
  }).formatToParts(now);
  const get=(key:string)=>parts.find(p=>p.type===key)?.value??"";
  const day=get("weekday"),minutes=Number(get("hour"))*60+Number(get("minute"));
  if(!["Mon","Tue","Wed","Thu","Fri"].includes(day)) return false;
  return exchange==="XETR" ? minutes>=540 && minutes<1050 : minutes>=570 && minutes<960;
}

async function sendPush(db:ReturnType<typeof createClient>, levels:number[], monitor:any, spyPrice:number, spyDrawdown:number) {
  if(!levels.length) return {sent:0,failed:0};
  const {data:privateKey,error:keyError}=await db.rpc("get_etf_vapid_private_key");
  if(keyError||!privateKey) throw new Error("VAPID private key unavailable");
  const {data:subs,error}=await db.from("etf_push_subscriptions").select("id,endpoint,p256dh,auth").eq("owner_id",monitor.owner_id);
  if(error) throw error;
  webpush.setVapidDetails(APP_URL,VAPID_PUBLIC_KEY,privateKey);
  let sent=0,failed=0;
  for(const threshold of levels) for(const sub of subs??[]) {
    try {
      await webpush.sendNotification(
        {endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},
        JSON.stringify({
          title:`ETF Alert · ${monitor.etf_symbol} −${threshold}%`,
          body:`Referenčný SPY dosiahol pokles ${spyDrawdown.toFixed(2)}%. ${monitor.etf_symbol}: posledná cena ${Number(monitor.current_price??0).toFixed(2)} ${monitor.etf_currency}. SPY: $${spyPrice.toFixed(2)}.`,
          url:APP_URL,
        }),
        {TTL:3600},
      );
      sent++;
    } catch(error) {
      failed++;
      const status=(error as {statusCode?:number})?.statusCode;
      if(status===404||status===410) await db.from("etf_push_subscriptions").delete().eq("id",sub.id);
      else console.error("push delivery failed",status,error);
    }
  }
  return {sent,failed};
}

async function reserveEodCall(db:ReturnType<typeof createClient>) {
  const {data,error}=await db.rpc("reserve_eodhd_call");
  if(error) throw error;
  return data===true;
}

async function updateEodQuote(db:ReturnType<typeof createClient>, monitor:any, token:string, now:string) {
  const allowed=await reserveEodCall(db);
  if(!allowed) {
    await db.from("etf_monitors").update({last_eod_checked_at:now,eod_last_error:"Denný limit EODHD (18 volaní) je vyhradený.",updated_at:now}).eq("id",monitor.id);
    return {updated:false,reason:"Denný limit EODHD (18 volaní) je vyhradený."};
  }
  const exchange=monitor.etf_exchange==="XETR"||monitor.etf_exchange==="XETRA"?"XETRA":monitor.etf_exchange;
  const url=new URL(`https://eodhd.com/api/real-time/${monitor.etf_symbol}.${exchange}`);
  url.searchParams.set("api_token",token);
  url.searchParams.set("fmt","json");
  const response=await fetch(url);
  const quote=await response.json();
  if(!response.ok||quote?.error||quote?.code) throw new Error(quote?.message??quote?.error??"EODHD quote request failed");
  const price=Number(quote.close??quote.price);
  const high=Number(quote.high??price);
  if(!Number.isFinite(price)||price<=0) throw new Error("EODHD nevrátil platnú cenu ETF.");
  const ath=Math.max(Number(monitor.ath_price)||0,Number.isFinite(high)?high:price,price);
  const {error}=await db.from("etf_monitors").update({
    current_price:price,ath_price:ath,last_eod_checked_at:now,
    last_checked_at:now,data_status:"ok",last_error:null,eod_last_error:null,
    market_open:true,updated_at:now,
  }).eq("id",monitor.id);
  if(error) throw error;
  const {error:historyError}=await db.from("etf_price_history").insert({
    monitor_id:monitor.id,symbol:monitor.etf_symbol,price,price_at:now,source:"eodhd_delayed",
  });
  if(historyError) throw historyError;
  return {updated:true,price,ath};
}

Deno.serve(async(req:Request)=>{
  if(req.method!=="POST") return json({ok:false,error:"Method not allowed"},405);
  try {
    const url=Deno.env.get("SUPABASE_URL"),serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const twelveKey=Deno.env.get("TWELVE_DATA_API_KEY"),eodKey=Deno.env.get("EODHD_API_TOKEN");
    if(!url||!serviceKey||!twelveKey) return json({ok:false,error:"Backend configuration missing"},500);
    const db=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data:authorized,error:authError}=await db.rpc("verify_etf_cron_secret",{p_token:req.headers.get("x-etf-alert-cron")??""});
    if(authError||authorized!==true) return json({ok:false,error:"Unauthorized"},401);

    const {data:monitors,error:monitorError}=await db.from("etf_monitors").select("*");
    if(monitorError) throw monitorError;
    if(!monitors?.length) return json({ok:true,message:"No ETFs configured",monitors:[]});

    const nowDate=new Date(),now=nowDate.toISOString();
    const {data:reference,error:referenceError}=await db.from("etf_market_reference").select("*").eq("id",1).maybeSingle();
    if(referenceError) throw referenceError;
    const nyseOpen=marketSession("XNYS",nowDate);
    let spyPrice=Number(reference?.current_price)||0;
    let spyHigh=spyPrice;
    let spyAth=Number(reference?.ath_price)||0;
    let referenceCheckedAt=reference?.last_checked_at??null;
    let quoteUpdated=false;

    if(nyseOpen) {
      const referenceUrl=new URL("https://api.twelvedata.com/quote");
      referenceUrl.searchParams.set("symbol","SPY");
      referenceUrl.searchParams.set("mic_code","XNYS");
      referenceUrl.searchParams.set("apikey",twelveKey);
      const referenceResponse=await fetch(referenceUrl);
      const quote=await referenceResponse.json();
      if(!referenceResponse.ok||quote.status==="error"||quote.code) throw new Error(quote.message??"Twelve Data SPY quote failed");
      spyPrice=Number(quote.price??quote.close);
      spyHigh=Number(quote.high??spyPrice);
      if(!Number.isFinite(spyPrice)||spyPrice<=0) throw new Error("Twelve Data nevrátil platnú cenu SPY.");
      quoteUpdated=true;
    }

    if(!spyAth) {
      const historyUrl=new URL("https://api.twelvedata.com/time_series");
      historyUrl.searchParams.set("symbol","SPY");
      historyUrl.searchParams.set("interval","1day");
      historyUrl.searchParams.set("outputsize","5000");
      historyUrl.searchParams.set("order","ASC");
      historyUrl.searchParams.set("apikey",twelveKey);
      const historyResponse=await fetch(historyUrl),history=await historyResponse.json();
      if(!historyResponse.ok||history.status==="error"||!Array.isArray(history.values)) throw new Error(history.message??"Nepodarilo sa načítať historické ATH SPY.");
      spyAth=Math.max(...history.values.map((row:{high:string})=>Number(row.high)).filter(Number.isFinite));
      if(!spyPrice) spyPrice=Number(history.values[history.values.length-1]?.close);
    }
    if(!Number.isFinite(spyPrice)||spyPrice<=0||!Number.isFinite(spyAth)||spyAth<=0) throw new Error("SPY zatiaľ nemá platnú cenu alebo historické maximum.");

    const nextSpyAth=Math.max(spyAth,spyHigh,spyPrice);
    const newSpyAth=nextSpyAth>spyAth;
    const spyDrawdown=(1-spyPrice/nextSpyAth)*100;
    if(quoteUpdated||!reference?.current_price||!reference?.ath_price) {
      referenceCheckedAt=now;
      const {error:refUpdateError}=await db.from("etf_market_reference").upsert({
        id:1,symbol:"SPY",exchange:"XNYS",currency:"USD",current_price:spyPrice,
        ath_price:nextSpyAth,last_checked_at:now,data_status:"ok",last_error:null,updated_at:now,
      });
      if(refUpdateError) throw refUpdateError;
    }

    const results=[];
    for(const monitor of monitors) {
      const result:any={symbol:monitor.etf_symbol,spy_price:spyPrice,spy_drawdown_pct:Number(spyDrawdown.toFixed(2)),eod_updated:false};
      let currentMonitor=monitor;
      if(marketSession("XETR",nowDate)) {
        const last=monitor.last_eod_checked_at?new Date(monitor.last_eod_checked_at).getTime():0;
        const due=!last||nowDate.getTime()-last>=2*60*60*1000;
        if(due) {
          if(!eodKey) {
            result.eod_error="Chýba EODHD_API_TOKEN v Supabase Edge Function Secrets.";
            await db.from("etf_monitors").update({last_eod_checked_at:now,eod_last_error:result.eod_error,updated_at:now}).eq("id",monitor.id);
          } else {
            try {
              const update=await updateEodQuote(db,monitor,eodKey,now);
              result.eod_updated=update.updated;
              result.eod_reason=update.reason??null;
              if(update.updated) currentMonitor={...monitor,current_price:update.price,ath_price:update.ath,last_eod_checked_at:now};
            } catch(error) {
              result.eod_error=error instanceof Error?error.message:"EODHD quote failed";
              await db.from("etf_monitors").update({last_eod_checked_at:now,eod_last_error:result.eod_error,updated_at:now}).eq("id",monitor.id);
            }
          }
        }
      }

      const {data:levels,error:levelsError}=await db.from("etf_alert_levels")
        .select("id,threshold_pct,triggered").eq("monitor_id",monitor.id);
      if(levelsError) throw levelsError;
      const newly:number[]=[];
      for(const level of levels??[]) {
        const threshold=Number(level.threshold_pct);
        const crossed=nyseOpen && spyDrawdown>=threshold;
        const triggered=newSpyAth?crossed:Boolean(level.triggered)||crossed;
        const fresh=!Boolean(level.triggered)&&triggered;
        const target=Number(currentMonitor.ath_price)>0?Number(currentMonitor.ath_price)*(1-threshold/100):null;
        const {error:levelError}=await db.from("etf_alert_levels").update({
          target_price:target,triggered,
          triggered_at:triggered?(newSpyAth||!level.triggered?now:undefined):null,
        }).eq("id",level.id);
        if(levelError) throw levelError;
        if(fresh)newly.push(threshold);
      }
      let push={sent:0,failed:0};
      if(newly.length) push=await sendPush(db,newly,currentMonitor,spyPrice,spyDrawdown);
      result.newly_triggered=newly;
      result.push=push;
      results.push(result);
    }
    return json({ok:true,reference:{symbol:"SPY",price:spyPrice,ath:nextSpyAth,drawdown_pct:Number(spyDrawdown.toFixed(2)),checked_at:referenceCheckedAt,market_open:nyseOpen},monitors:results});
  } catch(error) {
    console.error("market-check failed",error);
    return json({ok:false,error:error instanceof Error?error.message:"Market check failed"},500);
  }
});