// PWA 化（2026-12-30）。manifest（public/manifest.webmanifest）と
// service worker（public/sw.js）をクライアント側で結線する。
// アイコンは hinogaku ロゴの仮置き（hinoapps の favicon を由来にする / public/icon-*.png）。
// SW は静的アセットのみ cache-first（/api・HTML は非キャッシュ）＝データ混線なしの低機能設計。
export default defineNuxtPlugin(() => {
  // useHead は SSR でも効くよう、サーバーチェックより前に置く（link タグを HTML に含めるため）
  useHead({
    link: [
      { rel: 'manifest', href: '/manifest.webmanifest' },
      { rel: 'icon', type: 'image/png', href: '/icon-192.png' },
      { rel: 'apple-touch-icon', href: '/icon-192.png' },
    ],
  })
  // SW 登録はクライアントのみ
  if (import.meta.server) return
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((e) => {
        // 登録失敗は致命的ではない（PWA なしでもアプリは従来どおり動作）→ 握りつぶす
        console.debug('SW registration failed:', e)
      })
    })
  }
})