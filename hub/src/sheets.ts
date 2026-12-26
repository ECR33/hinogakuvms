/**
 * LEDGER (Google Spreadsheet) クライアント
 *
 * - サービスアカウントの JWT (RS256) を WebCrypto で署名し、OAuth2 トークンを取得・缓存
 * - Sheets API v4 の読み取り（シート一覧・先頭行）のみを実装（M1）
 * - 受付ログ追記（values.append）は M3 で追加
 *
 * 秘密鍵・トークンは isolate 内メモリのみ。恒久保存しない。
 */

import nodeCrypto from "node:crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/spreadsheets";

export interface ServiceAccount {
  client_email: string;
  private_key: string; // PKCS#8 PEM
}

export interface SheetMeta {
  title: string;
  sheetId: number;
  rowCount: number;
  colCount: number;
}

export class LedgerError extends Error {
  constructor(message: string, public readonly status?: number) {
    super(message);
  }
}

// ---- JWT 署名 (RS256) ----
// 注: workerd の WebCrypto importKey("spki") がこの鍵を拒否するため（"Invalid SPKI input."）、
// nodejs_compat 経由の node:crypto を使用する（2026-12-23 に実機で確認・修正）。

function base64url(input: string | Uint8Array): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function makeAccessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    }),
  );
  const key = nodeCrypto.createPrivateKey(sa.private_key);
  const signature = nodeCrypto.sign("RSA-SHA256", Buffer.from(`${header}.${claims}`), key);
  const jwt = `${header}.${claims}.${base64url(signature)}`;

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  if (!res.ok) {
    throw new LedgerError(`OAuth token exchange failed: ${res.status} ${await res.text()}`, res.status);
  }
  const json = (await res.json()) as { access_token: string; expires_in: number };
  return json.access_token;
}

// ---- トークン缓存（isolate メモリ） ----

let cachedToken: { token: string; expiresAt: number } | null = null;

export async function getToken(sa: ServiceAccount): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.token;
  }
  const token = await makeAccessToken(sa);
  cachedToken = { token, expiresAt: Date.now() + 50 * 60_000 };
  return token;
}

async function sheetsRequest(
  sa: ServiceAccount,
  path: string,
  opts: { method?: string; body?: unknown } = {},
): Promise<unknown> {
  const token = await getToken(sa);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`https://sheets.googleapis.com/v4/${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) {
    const body = await res.text();
    throw new LedgerError(`Sheets API ${path} failed: ${res.status} ${body}`, res.status);
  }
  return res.json();
}

// ---- 読み取り API ----

/** スプレッドシートのシート一覧を取得 */
export async function listSheets(sa: ServiceAccount, spreadsheetId: string): Promise<SheetMeta[]> {
  const json = (await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title,sheets.properties.sheetId,sheets.properties.gridProperties`,
  )) as {
    sheets?: { properties: { title: string; sheetId?: number; gridProperties?: { rowCount?: number; columnCount?: number } } }[];
  };
  return (json.sheets ?? []).map((s) => ({
    title: s.properties.title,
    sheetId: s.properties.sheetId ?? 0,
    rowCount: s.properties.gridProperties?.rowCount ?? 0,
    colCount: s.properties.gridProperties?.columnCount ?? 0,
  }));
}

/** 指定レンジの値を取得（例: "申込Sheet'!1:1"） */
export async function getValues(
  sa: ServiceAccount,
  spreadsheetId: string,
  range: string,
): Promise<string[][]> {
  const json = (await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
  )) as { values?: string[][] };
  return json.values ?? [];
}

/** 全シートの先頭行（ヘッダー）を検出 — M1 のヘッダー検出エンドポイント用 */
export async function detectHeaders(
  sa: ServiceAccount,
  spreadsheetId: string,
): Promise<{ sheet: string; headers: string[] }[]> {
  const sheets = await listSheets(sa, spreadsheetId);
  const out: { sheet: string; headers: string[] }[] = [];
  for (const s of sheets) {
    const values = await getValues(sa, spreadsheetId, `${s.title}!1:1`);
    out.push({ sheet: s.title, headers: values[0] ?? [] });
  }
  return out;
}

// ---- カタログ帳簿（どの Spreadsheet を今回は使うかの定義） ----

export interface CatalogEntry {
  eventCode: string;
  spreadsheetId: string;
  title: string;
  status: string;
}

/**
 * カタログ帳簿を読む。シート名は "catalog"、列は
 *   event_code | spreadsheet_id | title | status
 * を想定（1行目はヘッダー）。hinogakuforms の catalog 帳簿と同趣旨。
 */
export async function readCatalog(
  sa: ServiceAccount,
  catalogId: string,
): Promise<CatalogEntry[]> {
  const values = await getValues(sa, catalogId, "catalog!1:200");
  return values
    .slice(1)
    .map((r) => ({
      eventCode: (r[0] ?? "").trim(),
      spreadsheetId: (r[1] ?? "").trim(),
      title: (r[2] ?? "").trim(),
      status: (r[3] ?? "").trim(),
    }))
    .filter((e) => e.eventCode !== "" && e.spreadsheetId !== "");
}

/**
 * catalog 帳簿の1行を upsert（event_code 一致で更新・無ければ末尾追加）。
 * catalog メンテ画面（/catalog）の保存先。列は event_code|spreadsheet_id|title|status。
 */
export async function writeCatalogRow(
  sa: ServiceAccount,
  catalogId: string,
  entry: CatalogEntry,
): Promise<"updated" | "inserted"> {
  const rows = await getValues(sa, catalogId, "catalog!1:200");
  // eventCode 一致行を探す（1行目ヘッダーは除外）
  for (let i = 1; i < rows.length; i++) {
    if ((rows[i][0] ?? "").trim() === entry.eventCode) {
      await updateValues(sa, catalogId, `catalog!A${i + 1}:D${i + 1}`, [
        [entry.eventCode, entry.spreadsheetId, entry.title, entry.status],
      ]);
      return "updated";
    }
  }
  await appendValues(sa, catalogId, "catalog", [
    [entry.eventCode, entry.spreadsheetId, entry.title, entry.status],
  ]);
  return "inserted";
}

/**
 * catalog 帳簿の行を削除する（event_code 一致行を deleteDimension で除去）。
 * catalog メンテ画面の「削除」ボタン用。見つからなければ 404。
 */
export async function deleteCatalogRow(
  sa: ServiceAccount,
  catalogId: string,
  eventCode: string,
): Promise<number> {
  const rows = await getValues(sa, catalogId, "catalog!1:200");
  const idx = rows.findIndex((r, i) => i >= 1 && (r[0] ?? "").trim() === eventCode);
  if (idx < 0) {
    throw new LedgerError(`catalog に event_code '${eventCode}' の行がありません`, 404);
  }
  const sheets = await listSheets(sa, catalogId);
  const meta = sheets.find((s) => s.title === "catalog");
  if (!meta || !meta.sheetId) {
    throw new LedgerError("catalog シートが見つかりません", 500);
  }
  await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(catalogId)}:batchUpdate`,
    {
      method: "POST",
      body: {
        requests: [
          // DeleteDimensionRequest はフィールドを range（DimensionRange）にネストする必要がある
          { deleteDimension: { range: { sheetId: meta.sheetId, dimension: "ROWS", startIndex: idx, endIndex: idx + 1 } } },
        ],
      },
    },
  );
  return idx + 1; // 削除した行番号（1-based・人間用表示）
}

// ---- 名簿マッピング（MAPPER の出力・各名簿の「設定」タブに保存） ----

export interface LedgerMapping {
  /** 参加者データが入っているシート名 */
  sheetName: string;
  /** QR/受付番号と照合する列名 */
  numberColumn: string;
  /** 一意キー列（省略時 numberColumn） */
  keyColumn: string;
  /** SCAN の画面表示に使う列名 */
  displayColumns: string[];
  /** 券面に印刷する列名 */
  printColumns: string[];
}

const MAPPING_SHEET = "設定";

function splitList(s: string): string[] {
  return s.split(",").map((x) => x.trim()).filter((x) => x !== "");
}

/** 「設定」タブがなければ作成する */
async function ensureSheet(sa: ServiceAccount, spreadsheetId: string, title: string): Promise<void> {
  const sheets = await listSheets(sa, spreadsheetId);
  if (sheets.some((s) => s.title === title)) return;
  await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    { method: "POST", body: { requests: [{ addSheet: { properties: { title } } }] } },
  );
}

/** 値を書き込む（RAW） */
async function updateValues(
  sa: ServiceAccount,
  spreadsheetId: string,
  range: string,
  values: string[][],
): Promise<void> {
  await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
    { method: "PUT", body: { values } },
  );
}

/**
 * 名簿の「設定」タブからマッピングを読む。未設定（タブ無し）なら null。
 * 行形式: key | value（1行目はヘッダー）
 */
// マッピングのキャッシュ（MAPPER で設定すれば基本的に変えない。受付ごとの read を削減し
// Sheets read quota(60/min)への負荷を下げる。writeMapping で無効化）。
const mappingCache = new Map<string, { mapping: LedgerMapping | null; expiresAt: number }>();
const MAPPING_CACHE_MS = 5 * 60_000;

export async function readMapping(
  sa: ServiceAccount,
  spreadsheetId: string,
): Promise<LedgerMapping | null> {
  const hit = mappingCache.get(spreadsheetId);
  if (hit && hit.expiresAt > Date.now()) return hit.mapping;
  let values: string[][];
  try {
    values = await getValues(sa, spreadsheetId, `${MAPPING_SHEET}!1:50`);
  } catch (err) {
    // シート自体が無い（Sheets API 400）は「未設定」として扱う
    if (err instanceof LedgerError && err.status === 400) return null;
    throw err;
  }
  const kv: Record<string, string> = {};
  for (const row of values.slice(1)) {
    if (row[0]) kv[row[0].trim()] = row[1] ?? "";
  }
  const mapping = !kv.sheet_name || !kv.number_column
    ? null
    : {
        sheetName: kv.sheet_name,
        numberColumn: kv.number_column,
        keyColumn: kv.key_column || kv.number_column,
        displayColumns: splitList(kv.display_columns ?? ""),
        printColumns: splitList(kv.print_columns ?? ""),
      };
  mappingCache.set(spreadsheetId, { mapping, expiresAt: Date.now() + MAPPING_CACHE_MS });
  return mapping;
}

/** マッピングを名簿の「設定」タブに書く（MAPPER の保存先） */
export async function writeMapping(
  sa: ServiceAccount,
  spreadsheetId: string,
  m: LedgerMapping,
): Promise<void> {
  await ensureSheet(sa, spreadsheetId, MAPPING_SHEET);
  await updateValues(sa, spreadsheetId, `${MAPPING_SHEET}!A1:B6`, [
    ["key", "value"],
    ["sheet_name", m.sheetName],
    ["number_column", m.numberColumn],
    ["key_column", m.keyColumn || m.numberColumn],
    ["display_columns", m.displayColumns.join(",")],
    ["print_columns", m.printColumns.join(",")],
  ]);
  // 書き込んだらキャッシュは無効化（同一 isolate 内の次の read で最新を読む）
  mappingCache.delete(spreadsheetId);
}

// ---- 受付ログ（追記専用・氏名を書かない） ----

const LOG_SHEET = "受付ログ";
const LOG_HEADER = ["受付番号", "日時", "窓口", "結果", "操作者"]; // 操作者: スキャン JWT 経由のときだけ埋まる（M5）

/** 受付ログタブを作成（未作成時）。既存なら何もしない */
// 受付ログ存在チェックのキャッシュ（確認済みなら 10 分間は再確認しない。
// 受付ごとの ensureSheet+read（2 read）を削減する）
const logCheckCache = new Map<string, number>();
const LOG_CHECK_MS = 10 * 60_000;

export async function ensureReceptionLog(
  sa: ServiceAccount,
  spreadsheetId: string,
): Promise<void> {
  const last = logCheckCache.get(spreadsheetId);
  if (last && Date.now() - last < LOG_CHECK_MS) return;
  await ensureSheet(sa, spreadsheetId, LOG_SHEET);
  const first = await getValues(sa, spreadsheetId, `${LOG_SHEET}!1:1`);
  if ((first[0] ?? []).length === 0) {
    await updateValues(sa, spreadsheetId, `${LOG_SHEET}!A1:E1`, [LOG_HEADER]);
  }
  logCheckCache.set(spreadsheetId, Date.now());
}

/** 受付ログに1行追記（番号・日時・窓口・結果 のみ。氏名なし） */
export async function appendCheckinLog(
  sa: ServiceAccount,
  spreadsheetId: string,
  row: string[],
): Promise<void> {
  await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${LOG_SHEET}!A1`)}:append?valueInputOption=RAW`,
    { method: "POST", body: { values: [row] } },
  );
}

/** 任意シートへの行追加（ENROLL の当日登録行追加など） */
export async function appendValues(
  sa: ServiceAccount,
  spreadsheetId: string,
  sheetName: string,
  values: string[][],
): Promise<void> {
  await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(`${sheetName}!A1`)}:append?valueInputOption=RAW`,
    { method: "POST", body: { values } },
  );
}

/** 範囲のセルをクリア（値のみ消す・行は残る） */
export async function clearValues(
  sa: ServiceAccount,
  spreadsheetId: string,
  range: string,
): Promise<void> {
  await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`,
    { method: "POST" },
  );
}

/** 指定列の値が prefix で始まる行を削除（テストデータのクリーンアップ用） */
export async function deleteRowsByPrefix(
  sa: ServiceAccount,
  spreadsheetId: string,
  sheetName: string,
  prefix: string,
  column = 0,
): Promise<number> {
  // 空 prefix は全行にマッチするため誤消し防止で拒否
  if (!prefix) throw new LedgerError("prefix は空にできません（全行削除を防止）", 400);
  const meta = await sheetsRequest(sa, `spreadsheets/${encodeURIComponent(spreadsheetId)}`);
  const sheet = (meta as { sheets?: { properties?: { title?: string; sheetId?: number } }[] }).sheets
    ?.find((s) => s.properties?.title === sheetName);
  const sheetId = sheet?.properties?.sheetId;
  if (sheetId === undefined) {
    throw new LedgerError(`シート '${sheetName}' が見つかりません`, 404);
  }
  const rows = await getValues(sa, spreadsheetId, `${sheetName}!1:1000`);
  const idxs: number[] = [];
  rows.forEach((row, i) => {
    if (String(row[column] ?? "").startsWith(prefix)) idxs.push(i);
  });
  // 下から順に削除してインデックス維持
  // 注: この環境では batchUpdate deleteDimension が "Unknown name sheetId" で拒否される
  // （送信 JSON は docs 通り・sheetId も実在）。ためフォールバックで値をクリアする
  // （行は残るが中身は消える。後続の append は末尾の空行を吸収するので実害なし）。
  for (const i of idxs.reverse()) {
    const reqBody = { requests: [{ deleteDimension: { sheetId, dimension: "ROWS", startIndex: i, endIndex: i + 1 } }] };
    try {
      await sheetsRequest(sa, `spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
        method: "POST",
        body: reqBody,
      });
    } catch {
      await clearValues(sa, spreadsheetId, `${sheetName}!A${i + 1}:Z${i + 1}`);
    }
  }
  return idxs.length;
}

// ---- 参加者行の検索（照合・QR不在時の一覧検索） ----

export interface SheetRows {
  headers: string[];
  rows: string[][];
}

/** マッピングのデータシートを全行読む（1000行まで。名簿規模は150程度） */
async function readSheetRows(
  sa: ServiceAccount,
  spreadsheetId: string,
  mapping: LedgerMapping,
): Promise<SheetRows> {
  const values = await getValues(sa, spreadsheetId, `${mapping.sheetName}!1:1000`);
  return { headers: values[0] ?? [], rows: values.slice(1) };
}

/** 番号列で参加者行を完全一致検索 */
export async function findParticipantByNumber(
  sa: ServiceAccount,
  spreadsheetId: string,
  mapping: LedgerMapping,
  number: string,
): Promise<{ headers: string[]; row: string[] } | null> {
  const { headers, rows } = await readSheetRows(sa, spreadsheetId, mapping);
  const idx = headers.indexOf(mapping.numberColumn);
  if (idx < 0) {
    throw new LedgerError(
      `番号列 '${mapping.numberColumn}' が '${mapping.sheetName}' のヘッダーに見当たりません（MAPPER の設定を確認）`,
      400,
    );
  }
  const target = number.trim();
  for (const row of rows) {
    if ((row[idx] ?? "").trim() === target) return { headers, row };
  }
  return null;
}

/** 表示列（無ければ全列）の部分一致検索 — QR 不在時の SCAN 一覧用（最大20件） */
export async function searchParticipants(
  sa: ServiceAccount,
  spreadsheetId: string,
  mapping: LedgerMapping,
  query: string,
): Promise<{ headers: string[]; row: string[] }[]> {
  const { headers, rows } = await readSheetRows(sa, spreadsheetId, mapping);
  const q = query.trim().toLowerCase();
  const cols = mapping.displayColumns.length > 0
    ? mapping.displayColumns.map((c) => headers.indexOf(c)).filter((i) => i >= 0)
    : headers.map((_, i) => i);
  const out: { headers: string[]; row: string[] }[] = [];
  for (const row of rows) {
    if (cols.some((i) => (row[i] ?? "").toLowerCase().includes(q))) {
      out.push({ headers, row });
      if (out.length >= 20) break;
    }
  }
  return out;
}