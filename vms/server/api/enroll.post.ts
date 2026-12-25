// 当日登録（hub /api/event/:eventId/enroll へプロキシ）。
// body: { eventId, values: {列名: 値}, window? }。受付番号自動採番・行追加・印刷キュー投入・ログ追記は hub が行う。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const body = await readBody<{ eventId?: string; values?: Record<string, string>; window?: string }>(event)
  const eventId = (body.eventId ?? '').trim()
  if (!eventId) throw createError({ statusCode: 400, statusMessage: 'eventId は必須です' })
  return callHub(`/api/event/${encodeURIComponent(eventId)}/enroll`, {
    method: 'POST',
    body: { values: body.values ?? {}, window: body.window ?? '' },
  })
})