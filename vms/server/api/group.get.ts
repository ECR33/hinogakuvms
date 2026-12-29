// グループ（同伴者まとめ）一覧（hub /api/event/:eventId/group へプロキシ）。?event=<code>&q=<メンバーの番号 or 氏名>
// 代表者受付用（2026-12-29）: メンバー1人を起点に同じグループ値の全員を印刷済み状態付きで返す。
// 受付画面「グループで印刷」から利用。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const eventId = String(q.event ?? '').trim()
  if (!eventId) throw createError({ statusCode: 400, statusMessage: 'event は必須です' })
  const query = String(q.q ?? '')
  const suffix = query ? `?q=${encodeURIComponent(query)}` : ''
  return callHub(`/api/event/${encodeURIComponent(eventId)}/group${suffix}`)
})