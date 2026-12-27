// 心臓部 Worker（hub/）への呼び出し。役員認可（requireOfficer）は呼ぶ前に完了済み。
// HUB_TOKEN は __env__（Worker の secret）→ process.env（Node dev）の順で読む
// （hinogakuforms server/utils/sheetsClient.ts の envCandidates と同じ方式）。
//
// 注（2026-12-28 UI 統一）: 旧 proxyHub（呼び出し側 Authorization 透過・designer 同一
// オリジン埋込専用）と hubQuery は、designer が vms ネイティブページ化し全ルートが
// requireOfficer＋callHub（server token）流儀に統一されたため削除した。h3 v1.x では
// event.url が deprecated/undefined（workerd で ERR_INVALID_URL）なので、各ルートは
// getQuery() を直接使うこと（2026-12-27 の教訓）。
function getEnv(name: string): string | undefined {
  const g = globalThis as { __env__?: Record<string, string> }
  const p = (globalThis as { process?: { env?: Record<string, string> } }).process
  const v = g.__env__?.[name] ?? p?.env?.[name]
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

export function hubUrl(): string {
  return getEnv('VMS_HUB_URL') ?? 'https://hinogaku-hub.hinogakupta.workers.dev'
}

/** hub の JSON API を叩く。path はクエリ込み可。失敗時は hub の error を statusMessage に運ぶ */
export async function callHub(
  path: string,
  opts: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {},
): Promise<unknown> {
  const token = getEnv('HUB_TOKEN')
  if (!token) {
    throw createError({ statusCode: 500, statusMessage: 'HUB_TOKEN 未設定（wrangler secret put HUB_TOKEN）' })
  }
  const res = await fetch(`${hubUrl()}${path}`, {
    method: opts.method ?? 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  })
  const text = await res.text()
  let json: unknown = text
  try {
    json = JSON.parse(text)
  } catch {
    /* 非 JSON はそのまま */
  }
  if (!res.ok) {
    const err = (json as { error?: string })?.error
    throw createError({ statusCode: res.status, statusMessage: err ?? `hub エラー ${res.status}` })
  }
  return json
}