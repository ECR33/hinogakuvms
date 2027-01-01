// 名簿マッピング読取（hub /api/mapping へプロキシ）。?event=<code>
import { requireMember } from '../utils/auth'
import { callHub } from '../utils/worker'

export default defineEventHandler(async (event) => {
  await requireMember(event)
  const q = getQuery(event)
  const qs = new URLSearchParams()
  if (q.event) qs.set('event', String(q.event))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return callHub(`/api/mapping${suffix}`)
})