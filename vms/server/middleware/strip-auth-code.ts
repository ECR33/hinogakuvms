// 迷走 OAuth コードのサーバー側インターセプト（2026-12-27 ユーザー報告2回目:
// `/?code=…` が残る）。クライアント plugin（01-clean-auth-url.ts）はhydration 後に動くため、
// 旧バンドル缓存・hydration 前の着地では効かないことがある。サーバー側なら **JS 有無・缓存に
// 依存せず** 全ケースで塞がれる。
// 規約: /api/ 配下（auth-callback 自身）以外の GET で ?code= があれば
// /api/auth-callback?code=… へリダイレクト（サーバ exchange＋クリーンリダイレクトを再利用）。
export default defineEventHandler((event) => {
  if (event.path.startsWith("/api/")) return
  const q = getQuery(event)
  const code = typeof q.code === "string" ? q.code : undefined
  if (!code) return
  return sendRedirect(event, "/api/auth-callback?code=" + encodeURIComponent(code))
})