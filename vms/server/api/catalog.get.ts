// catalog 一覧（hub /api/ledger/catalog へプロキシ）
import { requireMember } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireMember(event)
  return callHub('/api/ledger/catalog')
})