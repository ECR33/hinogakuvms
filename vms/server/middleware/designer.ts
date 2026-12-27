// /designer を hub のデザイナーページ（HTML）として配信（同一オリジン・2026-12-27 ユーザー依頼:
// iframe ではなく Cloudflare 側ルーティング）。
// セッション引き継ぎ（v2・2026-12-27）: vms 側セッションは **HttpOnly cookie**（@nuxtjs/supabase
// useSsrCookies 既定・@supabase/ssr）のため**クライアント JS からは読めない**（cookie→localStorage
// コピーブリッジはこれが見えず無効だった）。サーバーは cookie を読めるため、ここでセッションを
// 取り出しページへ __SB_SESSION として注入する → designer は supabase-js setSession で採用し、
// 従来どおり会員判定まで実行。cookie 方式（vms の方式）への统一・クライアント側コピーは廃止。
// データ API（/api/designs 等）は同ディレクトリのプロキシルートが hub へ中継。
import { hubUrl } from '../utils/worker'

/** base64url → utf8（パディング自動） */
function base64urlDecode(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/")
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : ""
  return Buffer.from(b64 + pad, "base64").toString("utf8")
}

/** cookie 値から supabase セッション JSON を探す（名前非依存）。
 *  @supabase/ssr の実際フォーマット対応（2026-12-27 v3）:
 *  - 値は "base64-" プレフィックス＋base64url(JSON)（cookieEncoding 既定）
 *  - 長い場合は `key.0` / `key.1` … の chunk に分割（combineChunks 同順で連結）
 *  - 単一 cookie（≤3180字）は key 本体。chunk 連結後は prefix 剥がして base64url decode
 *  旧実装は prefix を処理せず chunk も見ず、実 cookie で一切拾えていなかった（これが
 *  「効果なし」報告の根本）。 */
function readSessionFromCookies(hdr: string): Record<string, unknown> | null {
  if (!hdr) return null
  const pieces: Record<string, Array<{ order: number; value: string }>> = {}
  for (const part of hdr.split("; ")) {
    const eq = part.indexOf("=")
    if (eq < 1) continue
    const name = part.slice(0, eq)
    const value = part.slice(eq + 1)
    const m = /^(.*)\.([0-9]+)$/.exec(name)
    const base = m ? m[1] : name
    const order = m ? parseInt(m[2], 10) : -1 // -1 = 本体 cookie（単一ケース）
    const list = pieces[base] || (pieces[base] = [])
    if (!list.some((e) => e.order === order)) list.push({ order, value })
  }
  for (const base of Object.keys(pieces)) {
    const list = pieces[base]
    const bare = list.find((e) => e.order === -1)
    const combined = bare
      ? bare.value
      : list.sort((a, b) => a.order - b.order).map((e) => e.value).join("")
    if (!combined) continue
    const tries: string[] = []
    if (combined.startsWith("base64-")) tries.push(base64urlDecode(combined.slice(7)))
    tries.push(decodeURIComponent(combined))
    tries.push(combined)
    for (const t of tries) {
      let json: Record<string, unknown> | null = null
      try { json = JSON.parse(t) } catch { continue }
      if (json && typeof json.access_token === "string" && json.expires_at != null && json.user != null) return json
    }
  }
  return null
}

export default defineEventHandler(async (event) => {
  if (event.method !== "GET" || event.path !== "/designer") return
  const res = await fetch(`${hubUrl()}/designer`)
  const html = await res.text()
  // vms ナブ（layouts/default.vue）のミラーをデザイナー画面へ注入（一体感・2026-12-27 ユーザー依頼）。
  // hub HTML に vms の Tailwind はないため自己完結 <style>＋inline style。色・余白は main.css 準拠
  // （.nav-link: 12px #6b7280・hover #6366f1・active は semibold+underline／.btn: 枠#d1d5db・padding 8px 12px・
  //  14px・hover 枠/背景/文字 indigo）。レイアウトも default.vue 構造（title 左・右グループは flex-wrap）。
  // ログイン状態もミラー: 未ログインは title のみ（vms の v-if user 相当）。email／ログアウトは
  // サーバー側セッションから（cookie 読取り済み）。現在ページ「券面デザイナー」は active 表示。
  const style =
    '<style>' +
    '.vmsnav-link{font-size:12px;color:#6b7280;text-decoration:none;transition:color .15s}' +
    '.vmsnav-link:hover{color:#6366f1}' +
    '.vmsnav-link.active{font-weight:600;color:#6366f1;text-decoration:underline}' +
    '.vmsnav-btn{display:inline-block;cursor:pointer;white-space:nowrap;border-radius:4px;border:1px solid #d1d5db;background:#fff;padding:8px 12px;font-size:14px;color:#4b5563;text-decoration:none;transition:border-color .15s,background-color .15s,color .15s}' +
    '.vmsnav-btn:hover{border-color:#6366f1;background:#eef2ff;color:#6366f1}' +
    '</style>'
  const links =
    '<nav style="display:flex;flex-wrap:wrap;align-items:center;gap:12px">' +
    '<a class="vmsnav-link" href="/">ホーム</a>' +
    '<a class="vmsnav-link" href="/catalog">catalog</a>' +
    '<a class="vmsnav-link" href="/mapper">MAPPER</a>' +
    '<a class="vmsnav-link" href="/enroll">ENROLL</a>' +
    '<a class="vmsnav-link active" href="/designer">券面デザイナー</a>' +
    '</nav>'
  // HttpOnly cookie をサーバー側で読取り → ページ内 session 変数として注入（designer の initLogin が採用）
  const session = readSessionFromCookies(event.headers.get("cookie") ?? "")
  const user = session && typeof session === "object" ? (session as Record<string, unknown>) : null
  const email = user && user.user && typeof (user.user as Record<string, unknown>).email === "string" ? String((user.user as Record<string, unknown>).email) : ''
  const right = session
    ? '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:12px;font-size:12px;color:#4b5563">' +
      links +
      (email ? '<span style="max-width:14rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + email + '</span>' : '') +
      '<a class="vmsnav-btn" href="/api/logout">ログアウト</a>' +
      '</div>'
    : ''
  const nav =
    '<header style="border-bottom:1px solid #e5e7eb;background:#fff;padding:8px 16px;margin-bottom:12px">' +
    '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px">' +
    '<a href="/" style="font-size:14px;font-weight:600;color:#1f2937;text-decoration:none;white-space:nowrap">Hinogaku VMS</a>' +
    right +
    '</div></header>'
  const sessionScript = session ? '<script>window.__SB_SESSION = ' + JSON.stringify(session) + ';</script>' : ''
  const html2 = html.includes('<body>') ? html.replace('<body>', '<body>' + style + nav + sessionScript) : html
  setHeader(event, "Content-Type", "text/html; charset=utf-8")
  setResponseStatus(event, res.status)
  return html2
})