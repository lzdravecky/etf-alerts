const APP_ICON_VERSION='3';
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('push',event=>{let payload={};try{payload=event.data?event.data.json():{};}catch{payload={body:event.data?.text()||'ETF Alert upozornenie'};}event.waitUntil(self.registration.showNotification(payload.title||'ETF Alert',{body:payload.body||'Sledované ETF dosiahlo nastavenú hranicu.',icon:new URL('icon.svg',self.registration.scope).href,badge:new URL('icon.svg',self.registration.scope).href,data:{url:payload.url||self.registration.scope}}));});
self.addEventListener('notificationclick',event=>{event.notification.close();event.waitUntil(clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{const client=list.find(c=>'focus'in c);return client?client.focus():clients.openWindow(event.notification.data?.url||self.registration.scope);}));});
