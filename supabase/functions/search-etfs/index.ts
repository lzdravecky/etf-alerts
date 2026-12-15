const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"apikey, content-type","Access-Control-Allow-Methods":"GET, OPTIONS"};
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="GET")return new Response(JSON.stringify({error:"Method not allowed"}),{status:405,headers:{...cors,"Content-Type":"application/json"}});
 const q=new URL(req.url).searchParams.get("q")?.trim()??"";
 if(q.length<2)return new Response(JSON.stringify({results:[]}),{headers:{...cors,"Content-Type":"application/json"}});
 const key=Deno.env.get("TWELVE_DATA_API_KEY");
 if(!key)return new Response(JSON.stringify({error:"API key missing"}),{status:503,headers:{...cors,"Content-Type":"application/json"}});
 try{
  const u=new URL("https://api.twelvedata.com/etfs");u.searchParams.set("symbol",q);u.searchParams.set("outputsize","20");u.searchParams.set("show_plan","true");u.searchParams.set("apikey",key);
  const r=await fetch(u),data=await r.json();
  if(!r.ok||data.status==="error"||data.code)throw new Error(data.message??"ETF search failed");
  return new Response(JSON.stringify({results:Array.isArray(data.data)?data.data:[]}),{headers:{...cors,"Content-Type":"application/json"}});
 }catch(e){return new Response(JSON.stringify({error:e instanceof Error?e.message:"ETF search failed"}),{status:502,headers:{...cors,"Content-Type":"application/json"}});}
});