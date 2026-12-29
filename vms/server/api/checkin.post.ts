// 受付記録（hub /api/event/:eventId/checkin へプロキシ）。body: { eventId, number, window?, reprint? }
// 受付画面「探して印刷」タブ用（番号照合 → 二重防止 claim → 受付ログ → 印刷キュー投入）。
// reprint（意図的な再印刷・2026-12-30）: 二重防止を回避して印刷キューへ再投入（ログは「reprint」）。
// 「印刷済み」は hub が claim で判定して返す（status: recorded / done / unknown）。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const body = await readBody<{ eventId?: string; number?: string; window?: string; reprint?: boolean }>(event)
  const eventId = (body.eventId ?? '').trim()
  const number = (body.number ?? '').trim()
  if (!eventId) throw createError({ statusCode: 400, statusMessage: 'eventId は必須です' })
  if (!number) throw createError({ statusCode: 400, statusMessage: 'number は必須です' })
  return callHub(`/api/event/${encodeURIComponent(eventId)}/checkin`, {
    method: 'POST',
    body: { number, window: body.window ?? '', reprint: body.reprint === true },
  })
})