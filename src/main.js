import './style.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://ghfahidtliqrycizzdlm.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_UUZQ79xz9kxguCkS_zyRyQ_GG-sRRVz';

const statusEl = document.querySelector('#market-status');
function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
}

async function loadStatus() {
  setStatus('Načítavam…');
  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/get-monitor-status`, {
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error || 'Monitor nie je dostupný.');

    const lastCheck = document.querySelector('#last-check');
    if (!data.ok) {
      setStatus(data.code === 'MISSING_API_KEY' ? 'Čaká na API kľúč' : 'Čaká na dáta', 'pending');
      lastCheck.textContent = data.error || 'Čaká sa na prvé cenové dáta.';
      renderLevels(data.levels || []);
      return;
    }

    document.querySelector('#drawdown').textContent = `−${Math.abs(data.drawdown_pct).toFixed(2)} %`;
    document.querySelector('#current-price').textContent = `$${Number(data.current_price).toFixed(2)}`;
    document.querySelector('#ath-price').textContent = `$${Number(data.ath_price).toFixed(2)}`;
    lastCheck.textContent = data.checked_at
      ? `Posledná kontrola: ${new Date(data.checked_at).toLocaleString('sk-SK')}`
      : 'Čaká na prvú kontrolu.';
    setStatus(data.market_open ? 'USA otvorené' : 'USA zatvorené', data.market_open ? 'open' : 'closed');
    renderLevels(data.levels || []);
  } catch (error) {
    setStatus('Nedostupné', 'error');
    document.querySelector('#last-check').textContent = error.message;
  }
}

function renderLevels(levels) {
  if (!levels.length) return;
  document.querySelector('#levels').innerHTML = levels.map((level) => `
    <div class="level">
      <span>−${Number(level.threshold_pct)} %</span>
      <span class="level-price">${level.target_price == null ? '—' : '$' + Number(level.target_price).toFixed(2)}</span>
      <span class="level-state ${level.triggered ? 'triggered' : ''}">${level.triggered ? 'Aktivované' : '● Aktívne'}</span>
    </div>
  `).join('');
}

function explainNotifications() {
  alert('Push upozornenia ešte nie sú aktivované. Najprv dokončíme cenový monitoring a následne registráciu zariadení cez Web Push (VAPID).');
}

document.querySelector('#enable-notifications').addEventListener('click', explainNotifications);
document.querySelector('#refresh').addEventListener('click', loadStatus);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(new URL('sw.js', import.meta.env.BASE_URL))
    .catch((error) => console.error('Service worker registration failed:', error));
}

loadStatus();
