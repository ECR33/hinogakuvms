// テスト印刷（POST /api/designs/test・body: { eventId, design }）を hub へプロキシ。
// requireOfficer＋callHub（2026-12-28 UI 統一: designer が vms ネイティブページ化・proxyHub 撤去）。
import { requireOfficer } from '../../utils/auth'
import { callHub } from '../../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const body = await readBody(event)
  return callHub('/api/designs/test', { method: 'POST', body })
})