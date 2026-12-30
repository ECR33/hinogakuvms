// 最小 service worker（2026-12-30 PWA化）。
// 意図的低機能: 「インストール可能」条件（fetch ハンドラ付き SW）を満たすためのもので、
// キャッシュするのは **content-hash 付きの静的アセット（/_nuxt/ 配下・画像）のみ**。
// /api・/login・ナビゲーション（HTML）は一切キャッシュしない
// → 認証やデータ（受付ログ・印刷キュー）の古さ・混線は発生しない設計。
const CACHE = 'vms-static-v1';
const STATIC = /^\/_nuxt\/|\.png$|\.jpg$|\.jpeg$|\.webp$|\.svg$|\.woff2?$/;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // API・認証・HTML は常にネットワーク（キャッシュ禁止）
  if (url.pathname.startsWith('/api') || url.pathname.startsWith('/login')) return;
  if (!STATIC.test(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request);
    if (hit) return hit;
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone());
    return res;
  })());
});