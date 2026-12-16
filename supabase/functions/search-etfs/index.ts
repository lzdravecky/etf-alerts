const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"apikey, content-type","Access-Control-Allow-Methods":"GET, OPTIONS"};
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json"}});
const PRIORITY=["XETRA","F","PA","AS","MI","SW","LSE","VI","BR","MC","IR","ST","CO","HE","OL","WAR","PR","BU","AT","BE","DU","HM","MU","SG","TO"];
function queriesFor(q:string){
 const n=q.toLowerCase().replace(/[^a-z0-9]/g,"");
 if(["sp500","sandp500","snp500"].includes(n))return ["iShares Core S&P 500","Vanguard S&P 500","S&P 500"];
 if(n.includes("nasdaq")||n==="ndx")return ["Nasdaq 100","Invesco EQQQ NASDAQ-100 UCITS ETF"];
 if(n.includes("msciworld")||n==="world")return ["iShares Core MSCI World","MSCI World"];
 return [q];
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="GET")return json({error:"Method not allowed"},405);
 const q=new URL(req.url).searchParams.get("q")?.trim()??"";
 if(q.length<2)return json({results:[]});
 const token=Deno.env.get("EODHD_API_TOKEN");
 if(!token)return json({error:"V Supabase chýba EODHD_API_TOKEN."},503);
 try{
  const merged=new Map<string,any>();
  for(const term of queriesFor(q)){
   const u=new URL(`https://eodhd.com/api/search/${encodeURIComponent(term)}`);
   u.searchParams.set("api_token",token);u.searchParams.set("fmt","json");u.searchParams.set("type","etf");u.searchParams.set("limit","100");
   const r=await fetch(u),raw=await r.text();let data:any;
   try{data=JSON.parse(raw);}catch{throw new Error(raw.trim()||"EODHD vrátil neplatnú odpoveď.");}
   if(!r.ok||!Array.isArray(data))throw new Error(data?.message??"EODHD vyhľadávanie ETF zlyhalo.");
   for(const x of data){
    if(!x.Code||!x.Exchange||!x.Name)continue;
    const currency=String(x.Currency??"").toUpperCase(),exchange=String(x.Exchange).toUpperCase();
    if(currency!=="EUR"||!PRIORITY.includes(exchange))continue;
    const item={symbol:String(x.Code),name:String(x.Name),exchange,currency,country:String(x.Country??""),mic_code:exchange};
    merged.set(`${item.symbol}.${item.exchange}`,item);
   }
  }
  const results=[...merged.values()].sort((a,b)=>{
   const ae=a.symbol.toLowerCase()===q.toLowerCase()?0:1,be=b.symbol.toLowerCase()===q.toLowerCase()?0:1;
   return ae-be||PRIORITY.indexOf(a.exchange)-PRIORITY.indexOf(b.exchange)||a.name.localeCompare(b.name);
  }).slice(0,30);
  return json({results});
 }catch(e){return json({error:e instanceof Error?e.message:"ETF search failed"},502);}
});