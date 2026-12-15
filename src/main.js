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

const notificationButton = document.querySelector('#enable-notifications');
const PUSH_URL = `${SUPABASE_URL}/functions/v1/push-subscription`;

function urlBase64ToUint8Array(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

async function savePushSubscription(subscription) {
  const response = await fetch(PUSH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY },
    body: JSON.stringify(subscription.toJSON()),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Nepodarilo sa uložiť zariadenie.');
}

async function enableNotifications() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    alert('Tento prehliadač nepodporuje push upozornenia.');
    return;
  }
  if (!window.isSecureContext) {
    alert('Push upozornenia vyžadujú zabezpečené HTTPS pripojenie.');
    return;
  }

  notificationButton.disabled = true;
  notificationButton.textContent = 'Aktivujem…';
  try {
    let permission = Notification.permission;
    if (permission === 'default') permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      notificationButton.textContent = 'Zapnúť upozornenia';
      alert(permission === 'denied'
        ? 'Upozornenia sú v prehliadači zablokované. Povoľ ich v nastaveniach stránky.'
        : 'Povolenie upozornení nebolo udelené.');
      return;
    }

    const keyResponse = await fetch(PUSH_URL, { headers: { apikey: SUPABASE_PUBLISHABLE_KEY } });
    const keyData = await keyResponse.json();
    if (!keyResponse.ok || !keyData.publicKey) throw new Error('Nepodarilo sa načítať VAPID kľúč.');

    const registration = await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
      });
    }
    await savePushSubscription(subscription);
    notificationButton.textContent = 'Upozornenia sú zapnuté';
    notificationButton.classList.add('enabled');
  } catch (error) {
    console.error('Push subscription failed:', error);
    notificationButton.textContent = 'Zapnúť upozornenia';
    alert(error.message || 'Aktivácia upozornení zlyhala.');
  } finally {
    notificationButton.disabled = false;
  }
}

async function syncExistingSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      await savePushSubscription(subscription);
      notificationButton.textContent = 'Upozornenia sú zapnuté';
      notificationButton.classList.add('enabled');
    }
  } catch (error) {
    console.warn('Could not sync existing push subscription:', error);
  }
}

notificationButton.addEventListener('click', enableNotifications);
document.querySelector('#refresh').addEventListener('click', loadStatus);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register(new URL('sw.js', import.meta.env.BASE_URL))
    .catch((error) => console.error('Service worker registration failed:', error));
}

loadStatus();
syncExistingSubscription();
