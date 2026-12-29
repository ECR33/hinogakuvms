// 名簿の部分一致検索（hub /api/event/:eventId/search へプロキシ）。?event=<code>&q=<query>&f=<チップ値,カンマ区切り>
// 受付画面「探して印刷」タブ用（typeahead・氏名/所属サーチ＋チップ絞り込み）。最大20件・表示列またぎ。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const eventId = String(q.event ?? '').trim()
  if (!eventId) throw createError({ statusCode: 400, statusMessage: 'event は必須です' })
  const query = String(q.q ?? '')
  // f= チップ絞り込み値（カンマ区切り・そのまま中継・hub 側で完全一致）。配列が来ても String() で
  // カンマ結合されるため両挙動に安全（2026-12-29 チップの選択/解除）。
  const filters = String(q.f ?? '')
  const qs = new URLSearchParams()
  if (query) qs.set('q', query)
  if (filters) qs.set('f', filters)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return callHub(`/api/event/${encodeURIComponent(eventId)}/search${suffix}`)
})