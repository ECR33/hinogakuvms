// 迷走 OAuth コードのガード（2026-12-27 ユーザー報告: `/?code=…` が URL に見える）。
// 設計は /api/auth-callback（サーバ側で code→セッション cookie 化→クリーンな / へ）だが、
// Supabase が redirect_to を Site URL（ルート）へフォールバックする経路があると ?code= 付きで
// ルートに着き、アプリ側には cleaned 処理が無かった（＝コードが URL に見えていた）。
// 対策: 起動時に URL を検査 —
//  - ?code= あり → サーバー callback へ丸投げ（exchange＋クリーンリダイレクトを再利用）
//  - hash/query に access_token/refresh_token あり → supabase-js は保存済みのため URL だけ除去
export default defineNuxtPlugin(() => {
  if (import.meta.server) return
  const url = new URL(window.location.href)
  if (url.searchParams.has("code")) {
    // 迷走コードはサーバ callback へ（here での client exchange は verifier 依存で不安定なため、
    // 既存のサーバ exchange ＋ クリーンリダイレクトに丸投げする）
    window.location.replace("/api/auth-callback" + url.search)
    return
  }
  if (
    url.searchParams.has("access_token") ||
    url.searchParams.has("refresh_token") ||
    /access_token|refresh_token/.test(url.hash)
  ) {
    // トークン系は supabase-js（detectSessionInUrl）が保存済み → URL だけ除去
    window.history.replaceState({}, document.title, url.pathname)
  }
})