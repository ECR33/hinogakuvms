// 心臓部 Worker（hub/）への呼び出し。役員認可（requireOfficer）は呼ぶ前に完了済み。
// HUB_TOKEN は __env__（Worker の secret）→ process.env（Node dev）の順で読む
// （hinogakuforms server/utils/sheetsClient.ts の envCandidates と同じ方式）。
function getEnv(name: string): string | undefined {
  const g = globalThis as { __env__?: Record<string, string> }
  const p = (globalThis as { process?: { env?: Record<string, string> } }).process
  const v = g.__env__?.[name] ?? p?.env?.[name]
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

export function hubUrl(): string {
  return getEnv('VMS_HUB_URL') ?? 'https://hinogaku-hub.hinogakupta.workers.dev'
}

/** 受信リクエストのクエリを "?a=b&…" 形式に再構築（無ければ ""）。
 *  h3 v1.x では event.url が deprecated/undefined（workerd で ERR_INVALID_URL になる）ため
 *  getQuery() 経由で組み立てる（designer の ?id= 等の中継用・2026-12-27）。 */
export function hubQuery(event: H3Event): string {
  const q = getQuery(event) as Record<string, unknown>
  const sp = new URLSearchParams()
  for (const k of Object.keys(q)) {
    const v = q[k]
    if (Array.isArray(v)) { for (const x of v) sp.append(k, String(x)) }
    else if (v !== undefined && v !== null) sp.append(k, String(v))
  }
  const s = sp.toString()
  return s ? "?" + s : ""
}

/** 呼び出し側の Authorization を**そのまま通して** hub へプロキシ（designer 同一オリジン埋込用・2026-12-27）。
 *  役員JWT／HUB_TOKEN の認可は hub 側が自身で行う（server token は注入しない）。
 *  失敗時は status/body をそのまま返す（designer が hub の error メッセージを表示するため）。 */
export async function proxyHub(event: H3Event, path: string): Promise<string> {
  const auth = event.headers.get("authorization") ?? ""
  const method = event.method
  const hasBody = method === "POST" || method === "PUT" || method === "PATCH"
  const res = await fetch(`${hubUrl()}${path}`, {
    method,
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: hasBody ? await readRawBody(event) : undefined,
  })
  const text = await res.text()
  setResponseStatus(event, res.status)
  setHeader(event, "Content-Type", "application/json; charset=utf-8")
  return text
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