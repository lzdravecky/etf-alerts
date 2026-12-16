const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"apikey, content-type","Access-Control-Allow-Methods":"GET, OPTIONS"};
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="GET")return new Response(JSON.stringify({error:"Method not allowed"}),{status:405,headers:{...cors,"Content-Type":"application/json"}});
 const q=new URL(req.url).searchParams.get("q")?.trim()??"";
 if(q.length<2)return new Response(JSON.stringify({results:[]}),{headers:{...cors,"Content-Type":"application/json"}});
 const token=Deno.env.get("EODHD_API_TOKEN");
 if(!token)return new Response(JSON.stringify({error:"V Supabase chýba EODHD_API_TOKEN."}),{status:503,headers:{...cors,"Content-Type":"application/json"}});
 try{
  const u=new URL(`https://eodhd.com/api/search/${encodeURIComponent(q)}`);
  u.searchParams.set("api_token",token);u.searchParams.set("fmt","json");u.searchParams.set("type","etf");u.searchParams.set("limit","30");
  const r=await fetch(u);const raw=await r.text();let data:any;
  try{data=JSON.parse(raw);}catch{throw new Error(raw.trim()||"EODHD vrátil neplatnú odpoveď.");}
  if(!r.ok||!Array.isArray(data))throw new Error(data?.message??"EODHD vyhľadávanie ETF zlyhalo.");
  const results=data.filter((x:any)=>x.Code&&x.Exchange&&x.Name).map((x:any)=>({symbol:String(x.Code),name:String(x.Name),exchange:String(x.Exchange),currency:String(x.Currency??""),country:String(x.Country??""),mic_code:String(x.Exchange??"")}));
  return new Response(JSON.stringify({results}),{headers:{...cors,"Content-Type":"application/json"}});
 }catch(e){return new Response(JSON.stringify({error:e instanceof Error?e.message:"ETF search failed"}),{status:502,headers:{...cors,"Content-Type":"application/json"}});}
});