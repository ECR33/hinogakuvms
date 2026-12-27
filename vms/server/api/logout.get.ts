// ログアウト（2026-12-27・デザイナー画面の vms ナブ ミラーから使用）:
// supabase 認証 cookie（HttpOnly 含む・chunk 名もリクエストにそのまま届く）を名指しで失効させ、
// /login へリダイレクト。@supabase/ssr の cookie 名は sb-…-auth-token（＋.0〜chunk）系のため
// 該当パターンをすべて Max-Age=0 で消す。
export default defineEventHandler((event) => {
  const hdr = event.headers.get("cookie") ?? ""
  const headers = new Headers({ Location: "/login" })
  for (const part of hdr.split("; ")) {
    const eq = part.indexOf("=")
    if (eq < 1) continue
    const name = part.slice(0, eq)
    if (/auth-token|sb-/i.test(name)) {
      headers.append("Set-Cookie", `${name}=; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; Path=/`)
    }
  }
  return new Response(null, { status: 302, headers })
})