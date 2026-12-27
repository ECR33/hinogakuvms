// designs 一覧を hub へ中継。二重モード（2026-12-27 ユーザー報告の修正）:
// - 呼び出し側に Authorization あり（designer 同一オリジン埋込）→ proxyHub でそのまま透過
//   （per-user の認可は hub 側が実施・server token には依存しない）
// - Authorization なし（vms 自身のページ例: mapper.vue のデザインドロップダウン・cookie 認証）
//   → requireOfficer 後 callHub（server token 注入）。headers/mapping と同じ流儀。
// 旧実装は proxyHub のみで、vms ページの $fetch（Authorization ヘッダーなし）は hub で 401
// となり一覧が常に空だった（「デザイン作成済みなのに MAPPER で『未設定』表示」の症状）。
import { requireOfficer } from '../utils/auth'
import { proxyHub, callHub, hubQuery } from '../utils/worker'

export default defineEventHandler(async (event) => {
  const suffix = hubQuery(event)
  const auth = event.headers.get('authorization')
  if (auth) return proxyHub(event, `/api/designs${suffix}`)
  await requireOfficer(event)
  return callHub(`/api/designs${suffix}`)
})