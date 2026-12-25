// catalog 行の削除（hub /api/ledger/catalog へ DELETE プロキシ）
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const body = await readBody(event)
  return callHub('/api/ledger/catalog', { method: 'DELETE', body })
})