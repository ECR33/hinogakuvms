// catalog 一覧（hub /api/ledger/catalog へプロキシ）
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  return callHub('/api/ledger/catalog')
})