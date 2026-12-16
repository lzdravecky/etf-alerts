import './style.css';
const SUPABASE_URL=import.meta.env.VITE_SUPABASE_URL||'https://ghfahidtliqrycizzdlm.supabase.co';
const SUPABASE_KEY=import.meta.env.VITE_SUPABASE_ANON_KEY||'sb_publishable_UUZQ79xz9kxguCkS_zyRyQ_GG-sRRVz';
const API=`${SUPABASE_URL}/functions/v1/manage-monitors`;
const SEARCH=`${SUPABASE_URL}/functions/v1/search-etfs`;
const PUSH=`${SUPABASE_URL}/functions/v1/push-subscription`;
const BACKUP=`${SUPABASE_URL}/functions/v1/device-backup`;
const $=(s)=>document.querySelector(s);
const OWNER_KEY='etf-alert-device-id';
const OWNER_ID=localStorage.getItem(OWNER_KEY)||(()=>{const id=crypto.randomUUID();localStorage.setItem(OWNER_KEY,id);return id;})();
let selectedInstrument=null;
let latestFundsData={monitors:[],levels:[]};
let backupExpanded=false;
const searchButton=$('#search-funds');
async function searchFunds(){const q=$('#symbol').value.trim();if(q.length<2){$('#search-results').hidden=true;$('#search-results').innerHTML='';window.etfSearchResults=[];message($('#form-message'),'Zadaj aspoň 2 znaky tickeru alebo názvu.','error');return;}window.etfSearchResults=[];searchButton.disabled=true;searchButton.textContent='Hľadám…';$('#search-results').hidden=false;$('#search-results').innerHTML='<div class="search-hint">Hľadám v katalógu ETF…</div>';try{const data=await api(`${SEARCH}?q=${encodeURIComponent(q)}`);const results=data.results||[];if(!results.length){$('#search-results').innerHTML='<div class="search-hint">Nenašiel som zhodu. Skús iný ticker.</div>';return;}$('#search-results').innerHTML=results.map((item,i)=>{return `<button class="search-result" type="button" data-result="${i}"><span><strong>${escapeHtml(item.symbol)} · ${escapeHtml(item.name)}</strong><small>${escapeHtml(item.exchange)} · ${escapeHtml(item.currency)} · ${escapeHtml(item.country||'')}</small></span><em>Overí EODHD</em></button>`;}).join('');window.etfSearchResults=results;}catch(e){$('#search-results').innerHTML=`<div class="search-hint">${escapeHtml(e.message)}</div>`;}finally{searchButton.disabled=false;searchButton.textContent='Hľadať';}}
searchButton.addEventListener('click',searchFunds);
$('#symbol').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();searchFunds();}});
$('#search-results').addEventListener('click',e=>{const b=e.target.closest('[data-result]');if(!b)return;const item=window.etfSearchResults?.[Number(b.dataset.result)];if(!item)return;selectedInstrument=item;$('#symbol').value=item.symbol;$('#exchange').value=item.exchange;$('#search-results').hidden=true;$('#selected-fund').textContent=`Vybrané: ${item.name} · ${item.exchange}.`;message($('#form-message'),'','');});
$('#symbol').addEventListener('input',()=>{selectedInstrument=null;$('#exchange').value='';$('#selected-fund').textContent='';if(!$('#symbol').value.trim()){$('#search-results').hidden=true;$('#search-results').innerHTML='';window.etfSearchResults=[];}});
const appStatus=$('#app-status'),fundList=$('#fund-list'),form=$('#add-fund-form'),addButton=$('#add-fund-button');
$('#toggle-add-fund').addEventListener('click',()=>{
 const panel=$('.setup-panel');
 const expanded=panel.classList.toggle('is-expanded');
 panel.classList.toggle('is-collapsed',!expanded&&panel.classList.contains('has-funds'));
 $('#toggle-add-fund').textContent=expanded?'ZAVRIEŤ':'PRIDAŤ';
 if(expanded) $('#symbol').focus({preventScroll:true});
});
function message(el,text,kind=''){if(!el)return;el.textContent=text;el.dataset.kind=kind;}
async function api(url,options={}){
 const target=new URL(url,location.href);
 if(target.origin===new URL(SUPABASE_URL).origin&&target.pathname.endsWith('/manage-monitors'))target.searchParams.set('owner_id',OWNER_ID);
 let body=options.body;
 if(body&&typeof body==='string'){const parsed=JSON.parse(body);parsed.owner_id=OWNER_ID;body=JSON.stringify(parsed);}
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
 try{
  const r=await fetch(target,{...options,body,signal:controller.signal,headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json',...(options.headers||{})}});
  const data=await r.json();if(!r.ok)throw new Error(data.error||'Požiadavka zlyhala.');return data;
 }catch(error){if(error.name==='AbortError')throw new Error('Server neodpovedal do 12 sekúnd. Skús to znova.');throw error;}
 finally{clearTimeout(timer);}
}
function render(data){
 const monitors=data.monitors||[],levels=data.levels||[],reference=data.reference;
 latestFundsData={monitors,levels};
 renderBackupPanel(monitors.length);
 const count=monitors.length;
 $('#fund-count').textContent=`${count} ${count===1?'fond':count>=2&&count<=4?'fondy':'fondov'}`;
 const setupPanel=$('.setup-panel');
 setupPanel.classList.toggle('is-collapsed',count>0&&!setupPanel.classList.contains('is-expanded'));
 setupPanel.classList.toggle('has-funds',count>0);
 $('.setup-panel h2').textContent=count?'Pridaj svoj fond':'Pridaj svoj prvý fond';
 $('#toggle-add-fund').textContent=setupPanel.classList.contains('is-expanded')?'ZAVRIEŤ':'PRIDAŤ';
 $('#toggle-add-fund').hidden=count===0;
 setupPanel.classList.remove('is-loading');
 const references=data.references||[reference].filter(Boolean);
 const fundsPanel=$('.funds-panel');
 const referenceBySymbol=new Map(references.map(r=>[r.symbol,r]));
 if(!monitors.length){fundList.innerHTML='<div class="empty-state">Zatiaľ nemáš pridaný žiadny fond. Vyplň formulár vyššie a pridaj prvý.</div>';fundsPanel.classList.remove('is-loading');return;}
 fundList.innerHTML=monitors.map(m=>{
  const ls=levels.filter(l=>l.monitor_id===m.id);
  const price=m.current_price==null?'Čaká na EODHD dáta':`${Number(m.current_price).toFixed(2)} ${m.etf_currency}`;
  const ath=m.ath_price==null?'—':`${Number(m.ath_price).toFixed(2)} ${m.etf_currency}`;
  const checked=m.last_eod_checked_at?new Date(m.last_eod_checked_at).toLocaleString('sk-SK',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'Zatiaľ nenačítané';
  const fundDrawdown=Number(m.current_price)>0&&Number(m.ath_price)>0?(1-Number(m.current_price)/Number(m.ath_price))*100:null;
  const referenceState=referenceBySymbol.get(m.reference_symbol||'SPY');
  const referenceDrawdown=referenceState?.drawdown_pct==null?null:Number(referenceState.drawdown_pct);
  const chips=ls.map(l=>`<span class="level-chip ${Boolean(l.triggered)?'triggered':''}">−${Number(l.threshold_pct)} %</span>`).join('');
  const fundDrop=fundDrawdown===null?'Pokles od ATH: —':`Pokles od ATH: −${fundDrawdown.toFixed(2)} %`;
  const referenceSymbol=m.reference_symbol||'SPY';
  const referencePrice=Number(referenceState?.current_price)>0?`${Number(referenceState.current_price).toFixed(2)} ${referenceState.currency||'USD'}`:'Čaká sa na cenu';
  const referenceAth=Number(referenceState?.ath_price)>0?`${Number(referenceState.ath_price).toFixed(2)} ${referenceState.currency||'USD'}`:'—';
  const referenceDrop=referenceDrawdown===null?'Pokles od maxima: čaká sa na dáta':`Pokles od maxima: −${referenceDrawdown.toFixed(2)} %`;
  const referenceChecked=referenceState?.last_checked_at?new Date(referenceState.last_checked_at).toLocaleString('sk-SK',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'Zatiaľ nenačítané';
  const error=m.eod_last_error?`<small class="fund-error">${escapeHtml(m.eod_last_error)}</small>`:'';
  return `<article class="fund-card"><div class="fund-top"><div><div class="fund-title">${escapeHtml(m.etf_symbol)}</div><div class="fund-meta">${escapeHtml(m.etf_exchange)} · ${escapeHtml(m.etf_currency)}</div></div><div class="fund-price">${price}<small>Posledná cena ETF</small></div></div><div class="fund-meta fund-ath">Historické ATH: ${ath} · Aktualizované: ${checked}</div><div class="fund-drawdown">${fundDrop}</div>${error}<div class="fund-bottom"><div class="fund-reference-state"><div class="reference-heading"><strong>Referenčné ETF · ${escapeHtml(referenceSymbol)}</strong><details class="reference-info"><summary aria-label="Prečo sa používa referenčné ETF" title="Prečo sa používa referenčné ETF">i</summary><div>Referenčné ETF slúži ako ukazovateľ vývoja trhu. Poklesové hranice a upozornenia sa vyhodnocujú podľa jeho poklesu od historického maxima, nie podľa samotnej ceny sledovaného fondu.</div></details></div><div class="reference-metrics"><span>Cena: ${referencePrice}</span><span>Historické ATH: ${referenceAth}</span></div><div class="reference-metrics reference-secondary"><span>Aktualizované: ${referenceChecked}</span><span>${referenceDrop}</span></div></div><div class="fund-levels">${chips||'<span class="fund-meta">Bez hraníc</span>'}</div><div class="fund-actions"><button class="edit-fund" data-edit="${m.id}" type="button">Upraviť</button><button class="remove-fund" data-remove="${m.id}" type="button">Odstrániť</button></div></div></article>`;
 }).join('');
  fundsPanel.classList.remove('is-loading');
  const seenAth=JSON.parse(localStorage.getItem('etf-alert-seen-ath')||'{}');
  const unseenAth=monitors.filter(m=>m.new_ath_at&&seenAth[m.id]!==m.new_ath_at);
  if(unseenAth.length){
    for(const item of unseenAth)seenAth[item.id]=item.new_ath_at;
    localStorage.setItem('etf-alert-seen-ath',JSON.stringify(seenAth));
    const details=unseenAth.map(m=>`${m.etf_symbol}: ${Number(m.ath_price||0).toFixed(2)} ${m.etf_currency}`).join('\n');
    showModal(unseenAth.length===1?'Dosiahnuté nové ATH':'Dosiahnuté nové ATH fondov',details);
  }

}
function escapeHtml(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

function backupApi(payload){
 return fetch(BACKUP,{method:"POST",headers:{apikey:SUPABASE_KEY,"Content-Type":"application/json"},body:JSON.stringify(payload)})
  .then(async response=>{const data=await response.json();if(!response.ok)throw new Error(data.error||"Operácia zálohy zlyhala.");return data;});
}
function toBase64Url(bytes){let binary="";for(const byte of bytes)binary+=String.fromCharCode(byte);return btoa(binary).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/g,"");}
function fromBase64Url(value){const raw=atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4));return Uint8Array.from(raw,c=>c.charCodeAt(0));}
async function backupKey(password,salt){
 const material=await crypto.subtle.importKey("raw",new TextEncoder().encode(password.normalize("NFKC")),"PBKDF2",false,["deriveKey"]);
 return crypto.subtle.deriveKey({name:"PBKDF2",salt:salt,iterations:310000,hash:"SHA-256"},material,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
function renderBackupPanel(count){
 const root=$("#backup-content"),toggle=$("#backup-toggle"),summary=$("#backup-summary");
 const canCreate=count>0;
 toggle.textContent=canCreate?"VYTVORIŤ":"NAČÍTAŤ";
 summary.textContent=canCreate
  ?"Vytvor si bezpečnú zálohu fondov a nastavení upozornení pre prípad prenosu do nového zariadenia."
  :"Ak už máš vytvorenú zálohu, načítaj svoje fondy do tohto zariadenia pomocou obnovovacieho hesla.";
 root.innerHTML="";
 if(!backupExpanded)return;
 if(canCreate){
  root.innerHTML='<form id="backup-save-form" class="backup-form">'+
  '<label class="field"><span>Vytvor obnovovacie heslo (min. 12 znakov)</span><div class="password-input-wrap"><input id="backup-password" type="password" minlength="12" maxlength="128" autocomplete="new-password" required placeholder="Obnovovacie heslo"/><button class="password-toggle" type="button" data-password="backup-password" aria-label="Zobraziť heslo" title="Zobraziť heslo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></div></label>'+
  '<label class="field"><span>Potvrď obnovovacie heslo</span><div class="password-input-wrap"><input id="backup-password-confirm" type="password" minlength="12" maxlength="128" autocomplete="new-password" required placeholder="Zopakuj heslo"/><button class="password-toggle" type="button" data-password="backup-password-confirm" aria-label="Zobraziť heslo" title="Zobraziť heslo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></div></label>'+
  '<button class="primary" type="submit" id="backup-save-button">Vytvoriť zálohu</button><p class="form-message" id="backup-message" role="status"></p></form>'+
  '<p class="backup-note">Heslo sa neukladá. Záloha sa zašifruje pred odoslaním do databázy. Bez hesla ju nebude možné obnoviť.</p>';
 }else{
  root.innerHTML='<form id="backup-restore-form" class="backup-form">'+
  '<label class="field"><span>Obnovovacie heslo</span><div class="password-input-wrap"><input id="restore-password" type="password" minlength="12" maxlength="128" autocomplete="current-password" required placeholder="Zadaj obnovovacie heslo"/><button class="password-toggle" type="button" data-password="restore-password" aria-label="Zobraziť heslo" title="Zobraziť heslo"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></div></label>'+
  '<button class="primary" type="submit" id="backup-restore-button">Načítať zálohu</button><p class="form-message" id="backup-message" role="status"></p></form>'+
  '<div class="backup-demo"><p class="muted">Nemáš ešte fond? Na otestovanie zálohy môžeš pridať ukážkový SXR8 bez volania EODHD API.</p><button class="secondary" type="button" id="seed-demo-fund">Pridať testovací SXR8</button></div>';
 }
}
$("#backup-toggle").addEventListener("click",()=>{
 backupExpanded=!backupExpanded;
 renderBackupPanel(latestFundsData.monitors.length);
 if(backupExpanded)$("#backup-panel").scrollIntoView({behavior:"smooth",block:"nearest"});
});
$("#backup-panel").addEventListener("submit",async event=>{
 const form=event.target;
 if(form.id==="backup-save-form"){
  event.preventDefault();
  const password=$("#backup-password").value,confirm=$("#backup-password-confirm").value;
  if(password.length<12){message($("#backup-message"),"Heslo musí mať aspoň 12 znakov.","error");return;}
  if(password!==confirm){message($("#backup-message"),"Zadané heslá sa nezhodujú.","error");return;}
  const button=$("#backup-save-button");button.disabled=true;button.textContent="Vytváram zálohu…";
  try{
   const monitors=latestFundsData.monitors||[],levels=latestFundsData.levels||[];
   if(!monitors.length)throw new Error("Nie sú uložené žiadne fondy.");
   const payload={version:1,monitors:monitors.map(m=>({
    monitor:{etf_symbol:m.etf_symbol,etf_exchange:m.etf_exchange,etf_currency:m.etf_currency,reference_symbol:m.reference_symbol,reference_exchange:m.reference_exchange,reference_currency:m.reference_currency,current_price:m.current_price,ath_price:m.ath_price,last_checked_at:m.last_checked_at,market_open:m.market_open,data_status:m.data_status,last_error:m.last_error,last_eod_checked_at:m.last_eod_checked_at,eod_history_loaded_at:m.eod_history_loaded_at,eod_last_error:m.eod_last_error},
    levels:levels.filter(l=>l.monitor_id===m.id).map(l=>({threshold_pct:l.threshold_pct,triggered:l.triggered,triggered_at:l.triggered_at,target_price:l.target_price,initialized:l.initialized}))
   }))};
   const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
   const key=await backupKey(password,salt);
   const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv:iv},key,new TextEncoder().encode(JSON.stringify(payload)));
   await backupApi({action:"save",password:password,salt:toBase64Url(salt),iv:toBase64Url(iv),ciphertext:toBase64Url(new Uint8Array(encrypted))});
   form.reset();backupExpanded=false;renderBackupPanel(monitors.length);showModal("Záloha bola vytvorená","Bezpečne sa uložilo "+monitors.length+" fondov. Na novom telefóne použi rovnaké obnovovacie heslo.");
   message($("#backup-message"),"Záloha bola úspešne uložená.","success");
  }catch(error){message($("#backup-message"),error.message,"error");}
  finally{button.disabled=false;button.textContent="Zálohovať fondy";}
 }
 if(form.id==="backup-restore-form"){
  event.preventDefault();
  const password=$("#restore-password").value,button=$("#backup-restore-button");
  if(password.length<12){message($("#backup-message"),"Heslo musí mať aspoň 12 znakov.","error");return;}
  button.disabled=true;button.textContent="Načítavam zálohu…";
  try{
   const result=await backupApi({action:"load",password:password});
   const backup=result.backup;
   const key=await backupKey(password,fromBase64Url(backup.salt));
   let plaintext;
   try{plaintext=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromBase64Url(backup.iv)},key,fromBase64Url(backup.ciphertext));}
   catch{throw new Error("Zálohu sa nepodarilo dešifrovať. Skontroluj obnovovacie heslo.");}
   const payload=JSON.parse(new TextDecoder().decode(plaintext));
   const restored=await backupApi({action:"restore",password:password,owner_id:OWNER_ID,payload:payload});
   backupExpanded=false;await loadFunds();const restoredCount=Number(restored.restored)||0;const restoredMessage=restoredCount===1?"Úspešne sa obnovil 1 fond vrátane nastavených hraníc upozornení.":restoredCount>=2&&restoredCount<=4?`Úspešne sa obnovili ${restoredCount} fondy vrátane nastavených hraníc upozornení.`:`Úspešne sa obnovilo ${restoredCount} fondov vrátane nastavených hraníc upozornení.`;showModal("Záloha bola obnovená",restoredMessage);
  }catch(error){message($("#backup-message"),error.message,"error");}
  finally{button.disabled=false;button.textContent="Načítať zálohu";}
 }
});
$("#backup-panel").addEventListener("click",async event=>{
 const visibility=event.target.closest(".password-toggle");
 if(visibility){
  const input=$("#"+visibility.dataset.password);
  if(input){
   const showing=input.type==="password";
   input.type=showing?"text":"password";
   visibility.setAttribute("aria-label",showing?"Skryť heslo":"Zobraziť heslo");
   visibility.title=showing?"Skryť heslo":"Zobraziť heslo";
   visibility.classList.toggle("is-visible",showing);
  }
  return;
 }
 const button=event.target.closest("#seed-demo-fund");if(!button)return;
 button.disabled=true;button.textContent="Pridávam SXR8…";
 try{await backupApi({action:"seed-demo",owner_id:OWNER_ID});await loadFunds();showModal("Testovací SXR8 je pripravený","Pridal sa ukážkový SXR8 s cenou 711,34 EUR a ATH 755 EUR. Ide o testovacie, nie aktuálne živé dáta. Môžeš teraz vytvoriť zálohu.");}
 catch(error){message($("#backup-message"),error.message,"error");}
 finally{button.disabled=false;button.textContent="Pridať testovací SXR8";}
});

async function loadFunds(){
 appStatus.hidden=true;
 try{const data=await api(API);render(data);appStatus.hidden=true;return true;}
 catch(e){appStatus.hidden=false;appStatus.textContent='Chyba pripojenia';appStatus.dataset.kind='error';message($('#form-message'),e.message,'error');return false;}
}
async function initializeApp(){
 const loaded=await loadFunds();
 await checkPush();
 if(loaded)$('#app').classList.remove('is-loading');
 else{
  $('#app-loading p').textContent='Nepodarilo sa načítať tvoje fondy. Skontroluj pripojenie a skús to znova.';
  $('#app-retry').hidden=false;
 }
}
$('#app-retry').addEventListener('click',()=>{
 $('#app-retry').hidden=true;
 $('#app-loading p').textContent='Načítavam tvoje fondy…';
 initializeApp();
});
form.addEventListener('submit',async e=>{
 e.preventDefault();const thresholds=[...form.querySelectorAll('input[name="threshold"]:checked')].map(x=>Number(x.value));
 if(!selectedInstrument){message($('#form-message'),'Najprv vyhľadaj ETF a vyber konkrétnu burzu zo zoznamu.','error');return;}
 if(!thresholds.length){message($('#form-message'),'Vyber aspoň jednu percentuálnu hranicu.','error');return;}
 addButton.disabled=true;addButton.textContent='Pridávam fond…';message($('#form-message'),'Pridávam fond do sledovania…');
 try{
  const added=await api(API,{method:'POST',body:JSON.stringify({symbol:selectedInstrument.symbol,exchange:selectedInstrument.exchange,currency:selectedInstrument.currency,thresholds})});
  form.reset();selectedInstrument=null;$('#exchange').value='';$('#selected-fund').textContent='';$('#search-results').hidden=true;message($('#form-message'),'','');
  $('.setup-panel').classList.remove('is-expanded');
  await loadFunds();
  const fund=added.history;
  const fundDrawdown=fund&&Number(fund.close)>0&&Number(fund.ath)>0?(1-Number(fund.close)/Number(fund.ath))*100:null;
  const reference=added.reference;
  const referenceDrawdown=reference?.drawdown_pct==null?null:Number(reference.drawdown_pct);
  const active=referenceDrawdown===null?[]:thresholds.filter(threshold=>referenceDrawdown>=threshold).map(threshold=>'−'+threshold+' %');
  const fundLine=fundDrawdown===null?'Cena '+(added.monitor?.etf_symbol||'ETF')+': nepodarilo sa načítať':'Cena '+(added.monitor?.etf_symbol||'ETF')+': '+Number(fund.close).toFixed(2)+' '+(added.monitor?.etf_currency||'')+' · pokles od ATH −'+fundDrawdown.toFixed(2)+' % (ATH '+Number(fund.ath).toFixed(2)+')';
  const benchmarkLine=reference?.current_price==null?'Referenčné ETF: nepodarilo sa načítať aktuálnu cenu':reference.symbol+': '+Number(reference.current_price).toFixed(2)+' '+(reference.currency||'USD')+' · pokles od ATH '+(referenceDrawdown===null?'—':'−'+referenceDrawdown.toFixed(2)+' %');
  const status=referenceDrawdown===null?'Referenčné dáta sa zatiaľ nepodarilo načítať.':active.length?'Dosiahnuté hranice podľa '+reference.symbol+': '+active.join(', ')+'. Pri pridaní fondu sa push spätne neposiela.':'Zatiaľ nebola dosiahnutá žiadna z vybraných hraníc podľa '+reference.symbol+'.';
  showModal('Fond bol pridaný',fundLine+'\n\n'+benchmarkLine+'\n'+status);
 }catch(err){message($('#form-message'),err.message,'error');}
 finally{addButton.disabled=false;addButton.textContent='Pridať fond do sledovania';}
});
fundList.addEventListener('click',async e=>{
 const edit=e.target.closest('[data-edit]');
 if(edit){const card=edit.closest('.fund-card');const symbol=card?.querySelector('.fund-title')?.textContent||'fond';const current=[...card.querySelectorAll('.level-chip')].map(x=>Number(x.textContent.replace(/[^0-9.]/g,'')));openEditLevels(edit.dataset.edit,symbol,current);return;}
 const button=e.target.closest('[data-remove]');if(!button)return;
 const card=button.closest('.fund-card');const symbol=card?.querySelector('.fund-title')?.textContent||'fond';const ok=await confirmModal('Odstrániť fond?',`Naozaj chceš odstrániť ${symbol} aj jeho hranice upozornení?`);if(!ok)return;
 button.disabled=true;button.textContent='Mažem…';
 try{await api(API,{method:'DELETE',body:JSON.stringify({id:button.dataset.remove})});await loadFunds();}
 catch(err){button.disabled=false;button.textContent='Odstrániť';showModal('Odstránenie sa nepodarilo',err.message);}
});

function openEditLevels(id,symbol,current){
 const dialog=$('#edit-levels-dialog');$('#edit-levels-title').textContent=`Upraviť hranice · ${symbol}`;
 for(const input of dialog.querySelectorAll('input[name="edit-threshold"]'))input.checked=current.includes(Number(input.value));
 dialog.dataset.monitorId=id;$('#edit-levels-message').textContent='';dialog.showModal();
}
$('#edit-levels-cancel').addEventListener('click',()=>$('#edit-levels-dialog').close());
$('#edit-levels-save').addEventListener('click',async()=>{
 const dialog=$('#edit-levels-dialog'),id=dialog.dataset.monitorId;
 const thresholds=[...dialog.querySelectorAll('input[name="edit-threshold"]:checked')].map(x=>Number(x.value));
 if(!thresholds.length){$('#edit-levels-message').textContent='Vyber aspoň jednu hranicu.';$('#edit-levels-message').dataset.kind='error';return;}
 const save=$('#edit-levels-save');save.disabled=true;
 try{await api(API,{method:'PATCH',body:JSON.stringify({id,thresholds})});dialog.close();await loadFunds();showModal('Hranice boli upravené','Nové hranice upozornení boli uložené.');}
 catch(err){$('#edit-levels-message').textContent=err.message;$('#edit-levels-message').dataset.kind='error';}
 finally{save.disabled=false;}
});
function withTimeout(promise,ms,label){return Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error(label)),ms))]);}
function b64ToBytes(value){const pad='='.repeat((4-value.length%4)%4),raw=atob((value+pad).replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from([...raw].map(c=>c.charCodeAt(0)));}
const pushButton=$('#enable-notifications');
function updatePushState(enabled){pushButton.textContent=enabled?'Vypnúť':'Zapnúť';pushButton.dataset.enabled=String(enabled);const state=$('#push-message');if(state){state.textContent=enabled?'Push upozornenia sú aktívne.':'Push upozornenia nie sú aktivované.';state.dataset.kind='status';}}

async function enablePush(){
 if(!('serviceWorker'in navigator)||!('PushManager'in window)||!('Notification'in window)){message($('#push-message'),'Tento prehliadač nepodporuje push upozornenia.','error');return;}
 pushButton.disabled=true;
 try{
  const permission=Notification.permission==='granted'?'granted':await withTimeout(Notification.requestPermission(),15000,'Prehliadač neodpovedal na žiadosť o povolenie.');
  if(permission!=='granted')throw new Error(permission==='denied'?'Upozornenia sú zablokované v nastaveniach prehliadača.':'Povolenie upozornení nebolo udelené.');
  
  const registration=await withTimeout(navigator.serviceWorker.register(new URL(`${import.meta.env.BASE_URL}sw.js`,location.origin)),10000,'Registrácia Service Worker trvá príliš dlho.');
  await withTimeout(registration.update(),10000,'Service Worker sa nepodarilo aktualizovať.');
  let subscription=await withTimeout(registration.pushManager.getSubscription(),10000,'Prehliadač neodpovedá pri kontrole push registrácie.');
  if(!subscription){
   const key=await api(PUSH);
   subscription=await withTimeout(registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:b64ToBytes(key.publicKey)}),15000,'Registrácia push upozornení vypršala.');
  }
  await withTimeout(api(PUSH,{method:'POST',body:JSON.stringify({...subscription.toJSON(),owner_id:OWNER_ID})}),10000,'Uloženie zariadenia trvá príliš dlho.');
  updatePushState(true);
 }catch(err){message($('#push-message'),err.message||'Aktivácia upozornení zlyhala.','error');}
 finally{pushButton.disabled=false;}
}
async function disablePush(){
 pushButton.disabled=true;
 try{
  const registration=await navigator.serviceWorker.getRegistration(new URL(import.meta.env.BASE_URL,location.origin));
  const subscription=await registration?.pushManager.getSubscription();
  if(subscription){await api(PUSH,{method:'DELETE',body:JSON.stringify({endpoint:subscription.endpoint,owner_id:OWNER_ID})});await subscription.unsubscribe();}
  updatePushState(false);
 }catch(err){message($('#push-message'),err.message||'Vypnutie upozornení zlyhalo.','error');}
 finally{pushButton.disabled=false;}
}
pushButton.addEventListener('click',()=>pushButton.dataset.enabled==='true'?disablePush():enablePush());
async function checkPush(){
 if(!('Notification'in window)||Notification.permission!=='granted')return;
 try{const reg=await navigator.serviceWorker.getRegistration(new URL(import.meta.env.BASE_URL,location.origin));if(!reg)return;const sub=await reg.pushManager.getSubscription();if(sub){await api(PUSH,{method:'POST',body:JSON.stringify({...sub.toJSON(),owner_id:OWNER_ID})});updatePushState(true);}}
 catch(e){console.warn('Push registration sync failed',e);}
}
if('serviceWorker'in navigator&&import.meta.env.PROD){navigator.serviceWorker.register(new URL(`${import.meta.env.BASE_URL}sw.js`,location.origin),{updateViaCache:'none'}).then(reg=>reg.update()).catch(e=>console.warn('SW registration failed',e));}
function showModal(title,body){$('#app-modal-title').textContent=title;$('#app-modal-body').textContent=body;$('#app-modal').showModal();}
function confirmModal(title,body){return new Promise(resolve=>{const dialog=$('#app-confirm');$('#confirm-title').textContent=title;$('#confirm-body').textContent=body;dialog.returnValue='cancel';dialog.showModal();dialog.addEventListener('close',()=>resolve(dialog.returnValue==='confirm'),{once:true});});}
$('#app-modal-close').addEventListener('click',()=>$('#app-modal').close());
$('#confirm-cancel').addEventListener('click',()=>$('#app-confirm').close('cancel'));
$('#confirm-accept').addEventListener('click',()=>$('#app-confirm').close('confirm'));
initializeApp();