// デザイン削除（DELETE /api/designs?id=…）を hub へプロキシ。requireOfficer＋callHub。
// id はクエリ参数化（DELETE body は workerd の readBody がクラッシュするため・catalog.delete と同流儀）。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const suffix = q.id ? `?id=${encodeURIComponent(String(q.id))}` : ''
  return callHub(`/api/designs${suffix}`, { method: 'DELETE' })
})