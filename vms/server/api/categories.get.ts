// 絞り込み候補（hub /api/event/:eventId/categories へプロキシ）。?event=<code>
// 受付画面のカテゴリ/所属チップ用（mapping filterColumns の distinct 値・各列最大50）。
// filterColumns 未設定なら { columns: [], values: {} }（チップなし＝typeahead/番号にフォールバック）。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const eventId = String(q.event ?? '').trim()
  if (!eventId) throw createError({ statusCode: 400, statusMessage: 'event は必須です' })
  return callHub(`/api/event/${encodeURIComponent(eventId)}/categories`)
})