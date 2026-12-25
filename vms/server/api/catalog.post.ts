// catalog 行 upsert（hub へプロキシ）。body: { eventCode, spreadsheetId, title, status }
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const body = await readBody(event)
  return callHub('/api/ledger/catalog', { method: 'POST', body })
})