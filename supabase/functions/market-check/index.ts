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

async function sendPush(db:ReturnType<typeof createClient>, levels:number[], monitor:any, referenceSymbol:string, referencePrice:number, referenceDrawdown:number, newAth=false) {
  if(!levels.length&&!newAth) return {sent:0,failed:0};
  const {data:privateKey,error:keyError}=await db.rpc("get_etf_vapid_private_key");
  if(keyError||!privateKey) throw new Error("VAPID private key unavailable");
  const {data:subs,error}=await db.from("etf_push_subscriptions").select("id,endpoint,p256dh,auth").eq("owner_id",monitor.owner_id);
  if(error) throw error;
  webpush.setVapidDetails(APP_URL,VAPID_PUBLIC_KEY,privateKey);
  let sent=0,failed=0;
  for(const sub of subs??[]) {
    const notifications=[
      ...(newAth?[{title:`ETF Alert · Nové ATH ${monitor.etf_symbol}`,body:`${monitor.etf_symbol} dosiahol nové historické maximum ${Number(monitor.ath_price??0).toFixed(2)} ${monitor.etf_currency}.`}]:[]),
      ...levels.map((threshold:number)=>({title:`ETF Alert · ${monitor.etf_symbol} −${threshold}%`,body:`Referenčný ${referenceSymbol} dosiahol pokles ${referenceDrawdown.toFixed(2)}%. ${monitor.etf_symbol}: posledná cena ${Number(monitor.current_price??0).toFixed(2)} ${monitor.etf_currency}. ${referenceSymbol}: ${referencePrice.toFixed(2)}.`})),
    ];
    for(const notification of notifications) {
      try {
        await webpush.sendNotification(
          {endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},
          JSON.stringify({...notification,url:APP_URL}),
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
  const {data:storedAth,error:athReadError}=await db.from("etf_fund_ath").select("ath_price").eq("symbol",monitor.etf_symbol).eq("exchange",monitor.etf_exchange).maybeSingle();
  if(athReadError) throw athReadError;
  const previousAth=Number(storedAth?.ath_price)||Number(monitor.ath_price)||0;
  const ath=Math.max(previousAth,Number.isFinite(high)?high:price,price);
  const newAth=ath>previousAth;
  const {error:athUpdateError}=await db.from("etf_fund_ath").upsert({
    symbol:monitor.etf_symbol,exchange:monitor.etf_exchange,currency:monitor.etf_currency,
    current_price:price,ath_price:ath,updated_at:now,
  },{onConflict:"symbol,exchange"});
  if(athUpdateError) throw athUpdateError;
  const {error}=await db.from("etf_monitors").update({
    current_price:price,ath_price:ath,last_eod_checked_at:now,
    last_checked_at:now,data_status:"ok",last_error:null,eod_last_error:null,
    market_open:true,updated_at:now,...(newAth?{new_ath_at:now}:{ }),
  }).eq("etf_symbol",monitor.etf_symbol).eq("etf_exchange",monitor.etf_exchange);
  if(error) throw error;
  const {error:historyError}=await db.from("etf_price_history").insert({
    monitor_id:monitor.id,symbol:monitor.etf_symbol,price,price_at:now,source:"eodhd_delayed",
  });
  if(historyError) throw historyError;
  return {updated:true,price,ath,newAth};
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
    const nyseOpen=marketSession("XNYS",nowDate);
    const neededSymbols=[...new Set((monitors??[]).map((m:any)=>String(m.reference_symbol??"SPY").toUpperCase()))];
    const {data:storedReferences,error:referenceError}=await db.from("etf_market_reference").select("*").in("symbol",neededSymbols);
    if(referenceError) throw referenceError;
    const referenceBySymbol=new Map<string,any>((storedReferences??[]).map((r:any)=>[r.symbol,r]));
    const referenceIds:Record<string,number>={SPY:1,QQQ:2,URTH:3};
    const referenceData=new Map<string,any>();

    for(const symbol of neededSymbols) {
      const stored=referenceBySymbol.get(symbol);
      if(!stored) throw new Error(`Chýba konfigurácia referenčného ETF ${symbol}.`);
      let price=Number(stored.current_price)||0;
      let high=price;
      let ath=Number(stored.ath_price)||0;
      let checkedAt=stored.last_checked_at??null;
      let quoteUpdated=false;

      if(nyseOpen) {
        const quoteUrl=new URL("https://api.twelvedata.com/quote");
        quoteUrl.searchParams.set("symbol",symbol);
        quoteUrl.searchParams.set("mic_code",stored.exchange);
        quoteUrl.searchParams.set("apikey",twelveKey);
        const quoteResponse=await fetch(quoteUrl);
        const quote=await quoteResponse.json();
        if(!quoteResponse.ok||quote.status==="error"||quote.code) throw new Error(quote.message??`Twelve Data ${symbol} quote failed`);
        price=Number(quote.price??quote.close);
        high=Number(quote.high??price);
        if(!Number.isFinite(price)||price<=0) throw new Error(`Twelve Data nevrátil platnú cenu ${symbol}.`);
        quoteUpdated=true;
      }

      if(!ath) {
        const historyUrl=new URL("https://api.twelvedata.com/time_series");
        historyUrl.searchParams.set("symbol",symbol);
        historyUrl.searchParams.set("mic_code",stored.exchange);
        historyUrl.searchParams.set("interval","1day");
        historyUrl.searchParams.set("outputsize","5000");
        historyUrl.searchParams.set("order","ASC");
        historyUrl.searchParams.set("apikey",twelveKey);
        const historyResponse=await fetch(historyUrl),history=await historyResponse.json();
        if(!historyResponse.ok||history.status==="error"||!Array.isArray(history.values)) throw new Error(history.message??`Nepodarilo sa načítať historické ATH ${symbol}.`);
        ath=Math.max(...history.values.map((row:{high:string})=>Number(row.high)).filter(Number.isFinite));
        if(!price) price=Number(history.values[history.values.length-1]?.close);
        if(!Number.isFinite(ath)||ath<=0) throw new Error(`Twelve Data nevrátilo platné historické maximum ${symbol}.`);
      }
      if(!Number.isFinite(price)||price<=0||!Number.isFinite(ath)||ath<=0) throw new Error(`${symbol} zatiaľ nemá platnú cenu alebo historické maximum.`);

      const nextAth=Math.max(ath,high,price);
      const newAth=nextAth>ath;
      const drawdown=(1-price/nextAth)*100;
      if(quoteUpdated||!stored.current_price||!stored.ath_price) {
        checkedAt=now;
        const {error:updateError}=await db.from("etf_market_reference").upsert({
          id:referenceIds[symbol],symbol,exchange:stored.exchange,currency:stored.currency,
          current_price:price,ath_price:nextAth,last_checked_at:now,data_status:"ok",
          last_error:null,updated_at:now,
        },{onConflict:"symbol"});
        if(updateError) throw updateError;
      }
      referenceData.set(symbol,{symbol,price,ath:nextAth,drawdown,checkedAt,marketOpen:nyseOpen,newAth});
    }

    const results=[];
    for(const monitor of monitors) {
      const referenceSymbol=String(monitor.reference_symbol??"SPY").toUpperCase();
      const reference=referenceData.get(referenceSymbol);
      if(!reference) throw new Error(`Chýbajú načítané dáta referencie ${referenceSymbol}.`);
      const result:any={symbol:monitor.etf_symbol,reference_symbol:referenceSymbol,reference_price:reference.price,reference_drawdown_pct:Number(reference.drawdown.toFixed(2)),eod_updated:false};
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
              if(update.updated) {
                currentMonitor={...monitor,current_price:update.price,ath_price:update.ath,last_eod_checked_at:now};
                if(update.newAth) {
                  const {data:owners,error:ownersError}=await db.from("etf_monitors").select("*").eq("etf_symbol",monitor.etf_symbol).eq("etf_exchange",monitor.etf_exchange);
                  if(ownersError) throw ownersError;
                  for(const ownerMonitor of owners??[]) await sendPush(db,[],{...ownerMonitor,current_price:update.price,ath_price:update.ath},referenceSymbol,reference.price,reference.drawdown,true);
                }
              }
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
        const crossed=reference.marketOpen && reference.drawdown>=threshold;
        const isOneShot=threshold===5;
        let triggered=Boolean(level.triggered);
        let fresh=false;
        if(reference.newAth) {
          triggered=crossed;
          fresh=false;
        } else if(!Boolean(level.initialized)) {
          triggered=crossed;
        } else if(triggered) {
          if(!isOneShot && reference.drawdown < threshold-2.5) triggered=false;
        } else if(crossed) {
          triggered=true;
          fresh=true;
        }
        const target=Number(currentMonitor.ath_price)>0?Number(currentMonitor.ath_price)*(1-threshold/100):null;
        const {error:levelError}=await db.from("etf_alert_levels").update({
          target_price:target,triggered,initialized:true,
          triggered_at:triggered?(fresh||reference.newAth?now:undefined):null,
        }).eq("id",level.id);
        if(levelError) throw levelError;
        if(fresh)newly.push(threshold);
      }
      let push={sent:0,failed:0};
      if(newly.length) push=await sendPush(db,newly,currentMonitor,referenceSymbol,reference.price,reference.drawdown);
      result.newly_triggered=newly;
      result.push=push;
      results.push(result);
    }
    return json({ok:true,references:[...referenceData.values()].map((r:any)=>({symbol:r.symbol,price:r.price,ath:r.ath,drawdown_pct:Number(r.drawdown.toFixed(2)),checked_at:r.checkedAt,market_open:r.marketOpen})),monitors:results});
  } catch(error) {
    console.error("market-check failed",error);
    return json({ok:false,error:error instanceof Error?error.message:"Market check failed"},500);
  }
});