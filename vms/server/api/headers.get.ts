// 名簿ヘッダー読取（hub /api/ledger/headers へプロキシ）。?event=<code> または ?spreadsheetId=
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const qs = new URLSearchParams()
  if (q.event) qs.set('event', String(q.event))
  if (q.spreadsheetId) qs.set('spreadsheetId', String(q.spreadsheetId))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return callHub(`/api/ledger/headers${suffix}`)
})