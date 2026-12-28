// 名簿の部分一致検索（hub /api/event/:eventId/search へプロキシ）。?event=<code>&q=<query>
// 受付画面「探して印刷」タブ用（typeahead・氏名/所属サーチ）。最大20件・表示列またぎ。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const eventId = String(q.event ?? '').trim()
  if (!eventId) throw createError({ statusCode: 400, statusMessage: 'event は必須です' })
  const query = String(q.q ?? '')
  const qs = new URLSearchParams()
  if (query) qs.set('q', query)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return callHub(`/api/event/${encodeURIComponent(eventId)}/search${suffix}`)
})