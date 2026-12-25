// 名簿マッピング書込（hub へプロキシ）。?event=<code>、body: { mapping: {...} }
import { requireOfficer } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireOfficer(event)
  const q = getQuery(event)
  const qs = new URLSearchParams()
  if (q.event) qs.set('event', String(q.event))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const body = await readBody(event)
  return callHub(`/api/mapping${suffix}`, { method: 'POST', body })
})