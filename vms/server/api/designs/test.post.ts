// designer のテスト印刷（POST /api/designs/test）を hub へ中継（同一オリジン埋込・2026-12-27）。
import { proxyHub, hubQuery } from '../../utils/worker'

export default defineEventHandler((event) => proxyHub(event, "/api/designs/test" + hubQuery(event)))