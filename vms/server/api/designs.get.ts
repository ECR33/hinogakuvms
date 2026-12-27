// designs 一覧読取（hub /api/designs へプロキシ）。requireOfficer＋callHub（server token）—
// headers/mapping と同じ流儀（2026-12-28 UI 統一: designer が vms ネイティブページ化したため、
// 旧来・呼び出し側 Authorization 透過の proxyHub は不要となり撤去。2026-12-27 の二重モード
// （「デザイン作成済みなのに MAPPER で『未設定』」の 401 修正）も、ネイティブ化で単一経路に converged）。
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  return callHub('/api/designs')
})