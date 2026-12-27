// designer 同一オリジン埋込（2026-12-27 ユーザー依頼: iframe ではなく Cloudflare 側ルーティング）。
// designer の API 呼び出し（/api/designs 等）を hub へ中継する。呼び出し側の Authorization は
// proxyHub がそのまま通す（認可は hub 側が実施・server token には依存しない）。
import { proxyHub, hubQuery } from '../utils/worker'

export default defineEventHandler((event) => proxyHub(event, "/api/designs" + hubQuery(event)))