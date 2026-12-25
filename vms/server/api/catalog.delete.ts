// catalog 行の削除（hub /api/ledger/catalog へ DELETE プロキシ）。
// eventCode はクエリパラメータで運ぶ。DELETE の JSON body は Nitro(cloudflare-module) の
// readBody が workerd でクラッシュするため（error 1101・2026-12-25 実測）、body を使わない。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const eventCode = String(q.eventCode ?? '').trim()
  if (!eventCode) throw createError({ statusCode: 400, statusMessage: 'eventCode が指定されていません' })
  return callHub(`/api/ledger/catalog?eventCode=${encodeURIComponent(eventCode)}`, { method: 'DELETE' })
})