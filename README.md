# ETF Alert

Jednoduchá PWA na sledovanie poklesu ETF pomocou referenčného symbolu SPY.

## Dohodnuté správanie
- Používateľ si vyberie ETF; prvým príkladom je SXR8.DE.
- SXR8.DE používa SPY (USD, NYSE Arca) ako referenčný monitorovací symbol.
- Pokles sa počíta od historického maxima SPY (ATH).
- Pri novom ATH sa maximum aktualizuje a stav poklesových upozornení sa resetuje.
- Kontroly plánujeme každých 15 minút počas hlavnej americkej seansy.
- Používa sa časové pásmo America/New_York.
- Push upozornenia cez PWA/Web Push.

## Architektúra
- Vite + JavaScript: frontend PWA.
- Supabase: databáza, Edge Functions, Cron.
- Twelve Data: cenové dáta pre SPY.
- Web Push: VAPID a service worker.

## Stav
Základná špecifikácia projektu. Skutočné ceny, ATH výpočty a push registrácia sa doplnia po konfigurácii Supabase, Twelve Data a VAPID.

## Lokálny vývoj
1. npm install
2. Skopíruj .env.example do .env.local a doplň Supabase URL a anon/publishable key.
3. npm run dev

Tajné API kľúče nikdy nevkladaj do frontendových VITE_ premenných ani do GitHub repozitára.
