import './style.css';
import { createClient } from '@supabase/supabase-js';
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || '';
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
const supabase = SUPABASE_URL && SUPABASE_ANON_KEY ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const statusEl = document.querySelector('#market-status');
function setStatus(text, kind=''){statusEl.textContent=text;statusEl.dataset.kind=kind;}
async function loadStatus(){
 if(!supabase){setStatus('Čaká na konfiguráciu','pending');return;}
 setStatus('Načítavam…');
 try{
  const {data,error}=await supabase.functions.invoke('get-monitor-status');if(error)throw error;if(!data?.ok)throw new Error(data?.error||'Monitor nie je nakonfigurovaný.');
  document.querySelector('#drawdown').textContent=data.drawdown_pct==null?'—':`−${Math.abs(data.drawdown_pct).toFixed(2)} %`;
  document.querySelector('#current-price').textContent=data.current_price==null?'—':`$${Number(data.current_price).toFixed(2)}`;
  document.querySelector('#ath-price').textContent=data.ath_price==null?'—':`$${Number(data.ath_price).toFixed(2)}`;
  document.querySelector('#last-check').textContent=data.checked_at?`Posledná kontrola: ${new Date(data.checked_at).toLocaleString('sk-SK')}`:'Čaká na prvú kontrolu.';
  setStatus(data.market_open?'USA otvorené':'USA zatvorené',data.market_open?'open':'closed');renderLevels(data.levels||[]);
 }catch(error){setStatus('Nedostupné','error');document.querySelector('#last-check').textContent=error.message;}
}
function renderLevels(levels){if(!levels.length)return;document.querySelector('#levels').innerHTML=levels.map(l=>`<div class="level"><span>−${Number(l.threshold_pct)} %</span><span class="level-price">${l.target_price==null?'—':'$'+Number(l.target_price).toFixed(2)}</span><span class="level-state ${l.triggered?'triggered':''}">${l.triggered?'Aktivované':'● Aktívne'}</span></div>`).join('');}
async function enableNotifications(){
 if(!('serviceWorker'in navigator)||!('PushManager'in window)){alert('Web Push nie je podporovaný. Na iPhone otvor stránku v Safari a pridaj ju na plochu.');return;}
 if(!supabase){alert('Najprv treba nakonfigurovať Supabase.');return;}
 const permission=await Notification.requestPermission();if(permission!=='granted'){alert('Povolenie upozornení nebolo udelené.');return;}
 alert('Povolenie prehliadača je zapnuté. Registráciu zariadenia dokončíme po nastavení VAPID kľúčov.');}
document.querySelector('#enable-notifications').addEventListener('click',enableNotifications);
document.querySelector('#refresh').addEventListener('click',loadStatus);
if('serviceWorker'in navigator&&import.meta.env.PROD)navigator.serviceWorker.register(new URL('sw.js', import.meta.env.BASE_URL)).catch(e=>console.error('Service worker registration failed:',e));
loadStatus();
