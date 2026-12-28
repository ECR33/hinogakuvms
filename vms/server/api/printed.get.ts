// 受付済み番号の一覧（hub /api/event/:eventId/printed へプロキシ）。?event=<code>
// 受付画面の「印刷済み」バッジ用（DO の冪等キャッシュ #seen を hub が返す）。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const eventId = String(q.event ?? '').trim()
  if (!eventId) throw createError({ statusCode: 400, statusMessage: 'event は必須です' })
  return callHub(`/api/event/${encodeURIComponent(eventId)}/printed`)
})