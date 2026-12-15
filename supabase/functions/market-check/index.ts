import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
const VAPID_PUBLIC_KEY="BBeYgeUAbxF3jlZSiLg_vfHcKyVVD-BRruRG56hFv5FSbQpPoMnvY_fTbhYdH_gLsL0PdXgVQBfXcehkAxDqIMs";
const APP_URL="https://lzdravecky.github.io/etf-alerts/";
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
function isMarketSession(exchange:string,now=new Date()){
  const zone=exchange==="XETR"?"Europe/Berlin":"America/New_York";
  const p=new Intl.DateTimeFormat("en-US",{timeZone:zone,weekday:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
  const get=(k:string)=>p.find(x=>x.type===k)?.value??"";
  const day=get("weekday"),m=Number(get("hour"))*60+Number(get("minute"));
  return ["Mon","Tue","Wed","Thu","Fri"].includes(day)&&(exchange==="XETR"?(m>=540&&m<1050):(m>=570&&m<960));
}
async function sendPush(admin:ReturnType<typeof createClient>,levels:number[],symbol:string,price:number,currency:string,ownerId:string){
  if(!levels.length)return {sent:0,failed:0};
  const {data:privateKey,error:keyError}=await admin.rpc("get_etf_vapid_private_key");
  if(keyError||!privateKey)throw new Error("VAPID private key unavailable");
  const {data:subs,error}=await admin.from("etf_push_subscriptions").select("id,endpoint,p256dh,auth").eq("owner_id",ownerId);
  if(error)throw error;
  webpush.setVapidDetails(APP_URL,VAPID_PUBLIC_KEY,privateKey);
  let sent=0,failed=0;
  for(const threshold of levels)for(const s of subs??[]){
    try{
      await webpush.sendNotification({endpoint:s.endpoint,keys:{p256dh:s.p256dh,auth:s.auth}},
        JSON.stringify({title:`ETF Alert · ${symbol} −${threshold}%`,body:`${symbol} klesol o ${threshold}% od historického maxima. Cena: ${price.toFixed(2)} ${currency}.`,url:APP_URL}),{TTL:3600});
      sent++;
    }catch(e){
      failed++;const code=(e as {statusCode?:number})?.statusCode;
      if(code===404||code===410)await admin.from("etf_push_subscriptions").delete().eq("id",s.id);
      else console.error("push delivery",code,e);
    }
  }
  return {sent,failed};
}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return json({ok:false,error:"Method not allowed"},405);
 try{
  const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),apiKey=Deno.env.get("TWELVE_DATA_API_KEY");
  if(!url||!key||!apiKey)return json({ok:false,error:"Backend configuration missing"},500);
  const db=createClient(url,key,{auth:{persistSession:false}});
  const {data:authorized,error:authError}=await db.rpc("verify_etf_cron_secret",{p_token:req.headers.get("x-etf-alert-cron")??""});
  if(authError||authorized!==true)return json({ok:false,error:"Unauthorized"},401);
  const {data:monitors,error}=await db.from("etf_monitors").select("*");
  if(error)throw error;
  const results=[];
  for(const monitor of monitors??[]){
   try{
    const quoteUrl=new URL("https://api.twelvedata.com/quote");
    quoteUrl.searchParams.set("symbol",monitor.reference_symbol);
    quoteUrl.searchParams.set("mic_code",monitor.reference_exchange);
    quoteUrl.searchParams.set("apikey",apiKey);
    const qr=await fetch(quoteUrl),quote=await qr.json();
    if(!qr.ok||quote.status==="error"||quote.code)throw new Error(quote.message??"Quote request failed");
    const price=Number(quote.price??quote.close),high=Number(quote.high??price);
    if(!Number.isFinite(price)||price<=0)throw new Error("Invalid quote price");
    let ath=Number(monitor.ath_price);
    if(!Number.isFinite(ath)||ath<=0){
      const hurl=new URL("https://api.twelvedata.com/time_series");
      hurl.searchParams.set("symbol",monitor.reference_symbol);hurl.searchParams.set("mic_code",monitor.reference_exchange);
      hurl.searchParams.set("interval","1day");hurl.searchParams.set("outputsize","5000");hurl.searchParams.set("order","ASC");hurl.searchParams.set("apikey",apiKey);
      const hr=await fetch(hurl),history=await hr.json();
      if(!hr.ok||history.status==="error"||!Array.isArray(history.values))throw new Error(history.message??"History request failed");
      ath=Math.max(...history.values.map((r:{high:string})=>Number(r.high)).filter(Number.isFinite));
    }
    const nextAth=Math.max(ath,high,price),newAth=nextAth>ath,now=new Date().toISOString();
    const marketOpen=typeof quote.is_market_open==="boolean"?quote.is_market_open:isMarketSession(monitor.reference_exchange);
    const {data:levels,error:le}=await db.from("etf_alert_levels").select("id,threshold_pct,triggered").eq("monitor_id",monitor.id);
    if(le)throw le;
    const {error:ue}=await db.from("etf_monitors").update({ath_price:nextAth,current_price:price,last_checked_at:now,market_open:marketOpen,data_status:"ok",last_error:null,updated_at:now}).eq("id",monitor.id);
    if(ue)throw ue;
    const newly:number[]=[];
    for(const level of levels??[]){
      const pct=Number(level.threshold_pct),crossed=price<=nextAth*(1-pct/100);
      const triggered=newAth?crossed:Boolean(level.triggered)||crossed;
      const fresh=!Boolean(level.triggered)&&triggered;
      const {error:ue2}=await db.from("etf_alert_levels").update({target_price:nextAth*(1-pct/100),triggered,triggered_at:triggered?(newAth||!level.triggered?now:undefined):null}).eq("id",level.id);
      if(ue2)throw ue2;if(fresh)newly.push(pct);
    }
    const {error:he}=await db.from("etf_price_history").insert({monitor_id:monitor.id,symbol:monitor.reference_symbol,price,price_at:now,source:"twelve_data"});
    if(he)throw he;
    let push={sent:0,failed:0};
    if(newly.length)push=await sendPush(db,newly,monitor.etf_symbol,price,monitor.etf_currency,monitor.owner_id);
    results.push({symbol:monitor.etf_symbol,ok:true,price,ath:nextAth,newly_triggered:newly,push});
   }catch(e){
    const message=e instanceof Error?e.message:"Unknown market check error";
    await db.from("etf_monitors").update({data_status:"error",last_error:message,last_checked_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("id",monitor.id);
    results.push({symbol:monitor.etf_symbol,ok:false,error:message});
   }
  }
  return json({ok:results.every(r=>r.ok),monitors:results});
 }catch(e){console.error("market-check failed",e);return json({ok:false,error:e instanceof Error?e.message:"Market check failed"},500);}
});