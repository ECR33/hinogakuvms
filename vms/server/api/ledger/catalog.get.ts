// designer が直接叩く catalog 一覧（GET /api/ledger/catalog）を hub へ中継（2026-12-27）。
// vms 自身の /api/catalog（callHub 経由・server token）とは別経路。designer の呼び出し元 auth を通す。
import { proxyHub, hubQuery } from '../../utils/worker'

export default defineEventHandler((event) => proxyHub(event, "/api/ledger/catalog" + hubQuery(event)))