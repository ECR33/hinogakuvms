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
  /** 受付画面の絞り込み列名（カテゴリ・所属など）— hub が distinct 値を候補チップとして返す。
   *  空＝チップなし（typeahead・番号 direct 入力のみで足りる場合） */
  filterColumns: string[];
  /** グループ（同伴者まとめ）列名 — 同一値の行が1グループ。代表者受付で「メンバー1人 →
   *  グループ全員」を引くために使う（2026-12-29）。空＝グループ機能なし（/group は 400） */
  groupColumn: string;
  /** 印刷する券面デザインの id（設定タブ print_design・P3 2026-12-27）。
   *  未設定＝RUNNER 既定のデザインを使う（HUB は job に design を同梱しない） */
  printDesign?: string;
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
        // 受付画面の絞り込み列（カテゴリ・所属など）: 空配列＝チップなし
        filterColumns: splitList(kv.filter_columns ?? ""),
        // グループ（同伴者まとめ）列（2026-12-29）: 空＝グループ機能有効なし
        groupColumn: kv.group_column?.trim() ?? "",
        // 券面デザイン選択（P3・2026-12-27）: 空・未設定は undefined（RUNNER 既定）
        printDesign: kv.print_design?.trim() || undefined,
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
  await updateValues(sa, spreadsheetId, `${MAPPING_SHEET}!A1:B9`, [
    ["key", "value"],
    ["sheet_name", m.sheetName],
    ["number_column", m.numberColumn],
    ["key_column", m.keyColumn || m.numberColumn],
    ["display_columns", m.displayColumns.join(",")],
    ["print_columns", m.printColumns.join(",")],
    // 受付画面の絞り込み列（カテゴリ・所属など）: 未設定なら空欄（チップなし）
    ["filter_columns", m.filterColumns.join(",")],
    // 券面デザイン選択（P3・2026-12-27）: 未設定なら空欄（RUNNER 既定）
    ["print_design", m.printDesign ?? ""],
    // グループ（同伴者まとめ）列（2026-12-29）: 未設定なら空欄（グループ機能なし）
    ["group_column", m.groupColumn ?? ""],
  ]);
  // 書き込んだらキャッシュは無効化（同一 isolate 内の次の read で最新を読む）
  mappingCache.delete(spreadsheetId);
}

// ---- 券面デザイン（ディザイナーの出力・catalog 帳簿の "designs" タブに保管） ----
//
// 保管は HUB 側（中央管理・2026-12-26 ユーザー決定）。RUNNER は print_job に
// 同梱されたデザインを受け取る（stateless・ローカル designs 不要）。
// 行形式: id | name | json（1行目はヘッダー・json は TicketDesign のシリアライズ）

export interface DesignStyle {
  /** fontSizesMm のキー（large / base / small など）。省略時 base 相当 */
  size?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
}

export interface DesignRow {
  /** fields のキー（mapping の printColumns ＋ システム項目: 窓口・到着時刻・印刷時刻） */
  field?: string;
  /** 固定文（field と排他） */
  text?: string;
  /** field の前の固定文（field と併用） */
  prefix?: string;
  /** 書式ヒント（例: hh:mm） */
  format?: string;
  style?: DesignStyle;
  // ---- 自由配置（2026-12-27 ユーザー依頼・テキストボックス化）----
  // 各行は券面上のテキストボックス。位置は券面ローカル mm（左上基準）。
  // 未設定（旧デザイン）は縦積み（flow）として扱う → 読込時に積 Positions へ移行。
  /** ボックス左上の x（mm・券面左端基準・0 以上） */
  xMm?: number;
  /** ボックス左上の y（mm・券面上端基準・0 以上） */
  yMm?: number;
  /** 幅モード: fit=コンテンツに合わせて伸びる / mm=指定 mm / roll=ロール紙の幅（widthMm） */
  wMode?: "fit" | "mm" | "roll";
  /** wMode=mm のときの幅（mm） */
  wMm?: number;
  /** テキストの寄せ: left / center / right（既定 left） */
  align?: "left" | "center" | "right";
}

/** グラフィック要素（2026-12-27 ユーザー依頼: 区切り線・枠線・角丸）。
 *  RUNNER 描画器（P4）が graphics（ラスタ）として描画する。太さ・角丸は mm。 */
export interface GraphicElement {
  /** 種別: line=区切り線 / box=枠（ボックス） */
  kind: "line" | "box";
  /** 左上 x（mm・券面左端基準・0 以上） */
  xMm: number;
  /** 左上 y（mm・券面上端基準・0 以上） */
  yMm: number;
  /** line: 長さ / box: 幅（mm・正） */
  widthMm: number;
  /** box の高さ（mm・正）。line では不使用 */
  heightMm?: number;
  /** 線の太さ／枠の線幅（mm・正）。省略時 既定 ~0.4 */
  thicknessMm?: number;
  /** box の角丸半径（mm・0 以上）。0=直角。省略時 0 */
  cornerRadiusMm?: number;
}

export interface TicketDesign {
  id: string;
  name: string;
  label: { continuous: boolean; autoCut: boolean; widthMm: number };
  /** 印刷方向（2026-12-27）: portrait=縦（行を縦に積む・テープ幅が券面の幅）/
   *  landscape=横（横長・内容が横に流れる・テープ幅が券面の高さ）。省略時 portrait。
   *  実プリンタへの写像（命令列の向き）は P4 で確定する。 */
  orientation?: "portrait" | "landscape";
  /** サイズ名 → mm。行の style.size はこのキーを参照する */
  fontSizesMm: Record<string, number>;
  rows: DesignRow[];
  /** グラフィック要素（区切り線・枠・角丸・任意・2026-12-27）。描画（ラスタ）は P4。 */
  graphics?: GraphicElement[];
  /** 編集時に使っていたグリッド幅（mm・2026-12-27 ユーザー依頼）。
   *  読込時に gridStep へ復元し、続きの編集で位置が想定外に动くのを防ぐ。省略時 5。 */
  gridMm?: number;
}

const DESIGNS_SHEET = "designs";
const DESIGNS_HEADER = ["id", "name", "json"];

/**
 * "designs" タブをヘッダー付きで作成する（未作成時のみ）。
 * readDesigns は values.slice(1)（1行目＝ヘッダーを飛ばす）で読むため、
 * タブ作成時にヘッダーを書かないと最初の デザインが1行目に入り読取から漏れる
 * （2026-12-26 スモークテストで実測・これを防ぐ）。writeCatalogRow の catalog
 * タブ同様に、作成＋ヘッダー書込をセットで行う。
 */
async function ensureDesignsSheet(sa: ServiceAccount, spreadsheetId: string): Promise<void> {
  const sheets = await listSheets(sa, spreadsheetId);
  if (sheets.some((s) => s.title === DESIGNS_SHEET)) return;
  await sheetsRequest(
    sa,
    `spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    { method: "POST", body: { requests: [{ addSheet: { properties: { title: DESIGNS_SHEET } } }] } },
  );
  await updateValues(sa, spreadsheetId, `${DESIGNS_SHEET}!A1:C1`, [DESIGNS_HEADER]);
}

/** デザイン読込の缓存（designs タブは滅多に変わらない。受付ごとの read を削減し
 *  Sheets read quota(60/min) への負荷を下げる。writeDesign/deleteDesign で無効化） */
const designsCache = new Map<string, { designs: TicketDesign[]; expiresAt: number }>();
const DESIGNS_CACHE_MS = 5 * 60_000;

/** "designs" タブがなければ作成する（ensureSheet を流用） */

/**
 * catalog 帳簿の "designs" タブからデザインを読む。タブ無しは「0件」として扱う。
 */
export async function readDesigns(sa: ServiceAccount, spreadsheetId: string): Promise<TicketDesign[]> {
  const hit = designsCache.get(spreadsheetId);
  if (hit && hit.expiresAt > Date.now()) return hit.designs;
  let values: string[][];
  try {
    values = await getValues(sa, spreadsheetId, `${DESIGNS_SHEET}!1:200`);
  } catch (err) {
    // シート自体が無い（Sheets API 400）は「未設定＝0件」として扱う
    if (err instanceof LedgerError && err.status === 400) {
      designsCache.set(spreadsheetId, { designs: [], expiresAt: Date.now() + DESIGNS_CACHE_MS });
      return [];
    }
    throw err;
  }
  const designs: TicketDesign[] = [];
  for (const row of values.slice(1)) {
    const id = (row[0] ?? "").trim();
    const json = row[2] ?? "";
    if (!id || !json) continue;
    try {
      const d = JSON.parse(json) as TicketDesign;
      if (d && typeof d === "object" && Array.isArray(d.rows)) designs.push(d);
    } catch {
      // 壊れた JSON の行は読み飛ばし（編集で修復してもらう）
    }
  }
  designsCache.set(spreadsheetId, { designs, expiresAt: Date.now() + DESIGNS_CACHE_MS });
  return designs;
}

/**
 * デザインを "designs" タブに upsert（id 一致で更新・無ければ末尾追加）。
 * 書き込んだら缓存は無効化（同一 isolate 内の次の read で最新を読む）。
 */
export async function writeDesign(
  sa: ServiceAccount,
  spreadsheetId: string,
  design: TicketDesign,
): Promise<"updated" | "inserted"> {
  await ensureDesignsSheet(sa, spreadsheetId);
  const rows = await getValues(sa, spreadsheetId, `${DESIGNS_SHEET}!1:200`);
  const line = [design.id, design.name, JSON.stringify(design)];
  for (let i = 1; i < rows.length; i++) {
    if ((rows[i][0] ?? "").trim() === design.id) {
      await updateValues(sa, spreadsheetId, `${DESIGNS_SHEET}!A${i + 1}:C${i + 1}`, [line]);
      designsCache.delete(spreadsheetId);
      return "updated";
    }
  }
  await appendValues(sa, spreadsheetId, DESIGNS_SHEET, [line]);
  designsCache.delete(spreadsheetId);
  return "inserted";
}

/**
 * デザインを削除する（id 一致行を deleteDimension で除去・失敗時は値をクリア）。
 * deleteRowsByPrefix と同じく、この環境では deleteDimension が "Unknown name sheetId"
 * で拒否されることがあるため clearValues にフォールバックする。
 */
export async function deleteDesign(
  sa: ServiceAccount,
  spreadsheetId: string,
  id: string,
): Promise<number> {
  const rows = await getValues(sa, spreadsheetId, `${DESIGNS_SHEET}!1:200`);
  const idx = rows.findIndex((r, i) => i >= 1 && (r[0] ?? "").trim() === id);
  if (idx < 0) throw new LedgerError(`designs に id '${id}' の行がありません`, 404);
  const sheets = await listSheets(sa, spreadsheetId);
  const meta = sheets.find((s) => s.title === DESIGNS_SHEET);
  if (meta && meta.sheetId) {
    try {
      await sheetsRequest(
        sa,
        `spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
        {
          method: "POST",
          body: {
            requests: [
              { deleteDimension: { range: { sheetId: meta.sheetId, dimension: "ROWS", startIndex: idx, endIndex: idx + 1 } } },
            ],
          },
        },
      );
    } catch {
      await clearValues(sa, spreadsheetId, `${DESIGNS_SHEET}!A${idx + 1}:C${idx + 1}`);
    }
  } else {
    await clearValues(sa, spreadsheetId, `${DESIGNS_SHEET}!A${idx + 1}:C${idx + 1}`);
  }
  designsCache.delete(spreadsheetId);
  return idx + 1; // 削除した行番号（1-based・人間用表示）
}

/**
 * デザインのスキーマ検証。問題なければ null、問題時はエラーメッセージ文字列。
 * 保存（POST /api/designs）とテスト印刷の両前で呼ぶ。
 */
export function validateDesign(d: TicketDesign): string | null {
  if (!d || typeof d !== "object") return "デザインオブジェクトではありません";
  if (!d.id || typeof d.id !== "string" || d.id.trim() === "") return "id は必須です";
  if (!/^[A-Za-z0-9_-]+$/.test(d.id.trim())) return "id は英数・ハイフン・アンダースコアのみ使用できます";
  if (!d.name || typeof d.name !== "string" || d.name.trim() === "") return "name は必須です";
  if (!d.label || typeof d.label !== "object") return "label は必須です";
  if (typeof d.label.widthMm !== "number" || !(d.label.widthMm > 0)) return "label.widthMm は正の数値である必要があります";
  if (typeof d.label.continuous !== "boolean") return "label.continuous は boolean である必要があります";
  if (typeof d.label.autoCut !== "boolean") return "label.autoCut は boolean である必要があります";
  if (d.orientation !== undefined && d.orientation !== "portrait" && d.orientation !== "landscape")
    return "orientation は portrait / landscape のみ使用できます（省略時 portrait）";
  if (d.gridMm !== undefined && (typeof d.gridMm !== "number" || !(d.gridMm > 0)))
    return "gridMm は正の数値である必要があります（省略時 5）";
  if (!d.fontSizesMm || typeof d.fontSizesMm !== "object" || Object.keys(d.fontSizesMm).length === 0)
    return "fontSizesMm は少なくとも1件必要です";
  for (const [k, v] of Object.entries(d.fontSizesMm)) {
    if (typeof v !== "number" || !(v > 0)) return `fontSizesMm['${k}'] は正の数値である必要があります`;
  }
  if (!Array.isArray(d.rows) || d.rows.length === 0) return "rows は1行以上必要です";
  for (let i = 0; i < d.rows.length; i++) {
    const r = d.rows[i];
    if (!r || typeof r !== "object") return `rows[${i}] が不正です`;
    const hasField = typeof r.field === "string" && r.field.trim() !== "";
    const hasText = typeof r.text === "string" && r.text !== "";
    if (!hasField && !hasText) return `rows[${i}] は field か text のどちらかが必要です`;
    if (hasField && hasText) return `rows[${i}] は field と text を同時に使えません`;
    if (r.prefix !== undefined && typeof r.prefix !== "string") return `rows[${i}].prefix は文字列である必要があります`;
    if (r.format !== undefined && typeof r.format !== "string") return `rows[${i}].format は文字列である必要があります`;
    if (r.style !== undefined) {
      if (typeof r.style !== "object") return `rows[${i}].style はオブジェクトである必要があります`;
      const allowed = ["size", "bold", "italic", "underline"];
      for (const k of Object.keys(r.style)) {
        if (!allowed.includes(k)) return `rows[${i}].style に未知のキー '${k}' があります（size/bold/italic/underline のみ）`;
      }
      if (r.style.size !== undefined) {
        if (typeof r.style.size !== "string" || !(r.style.size in d.fontSizesMm))
          return `rows[${i}].style.size '${r.style.size}' は fontSizesMm に定義されていません`;
      }
      if (r.style.bold !== undefined && typeof r.style.bold !== "boolean") return `rows[${i}].style.bold は boolean である必要があります`;
      if (r.style.italic !== undefined && typeof r.style.italic !== "boolean") return `rows[${i}].style.italic は boolean である必要があります`;
      if (r.style.underline !== undefined && typeof r.style.underline !== "boolean") return `rows[${i}].style.underline は boolean である必要があります`;
    }
    // ---- 自由配置フィールドの検証（2026-12-27）----
    if (r.xMm !== undefined && (typeof r.xMm !== "number" || !(r.xMm >= 0))) return `rows[${i}].xMm は 0 以上の数値である必要があります`;
    if (r.yMm !== undefined && (typeof r.yMm !== "number" || !(r.yMm >= 0))) return `rows[${i}].yMm は 0 以上の数値である必要があります`;
    if (r.wMode !== undefined && r.wMode !== "fit" && r.wMode !== "mm" && r.wMode !== "roll") return `rows[${i}].wMode は fit / mm / roll のみ使用できます`;
    if (r.wMode === "mm" && (typeof r.wMm !== "number" || !(r.wMm > 0))) return `rows[${i}] は wMode=mm のとき wMm（正の数値）が必要です`;
    if (r.align !== undefined && r.align !== "left" && r.align !== "center" && r.align !== "right") return `rows[${i}].align は left / center / right のみ使用できます`;
  }
  // ---- グラフィック要素の検証（2026-12-27）----
  if (d.graphics !== undefined) {
    if (!Array.isArray(d.graphics)) return "graphics は配列である必要があります";
    for (let i = 0; i < d.graphics.length; i++) {
      const g = d.graphics[i];
      if (!g || typeof g !== "object") return `graphics[${i}] が不正です`;
      if (g.kind !== "line" && g.kind !== "box") return `graphics[${i}].kind は line / box のみ使用できます`;
      if (typeof g.xMm !== "number" || !(g.xMm >= 0)) return `graphics[${i}].xMm は 0 以上の数値である必要があります`;
      if (typeof g.yMm !== "number" || !(g.yMm >= 0)) return `graphics[${i}].yMm は 0 以上の数値である必要があります`;
      if (typeof g.widthMm !== "number" || !(g.widthMm > 0)) return `graphics[${i}].widthMm は正の数値である必要があります`;
      if (g.kind === "box" && (typeof g.heightMm !== "number" || !(g.heightMm > 0))) return `graphics[${i}] は kind=box のとき heightMm（正の数値）が必要です`;
      if (g.thicknessMm !== undefined && (typeof g.thicknessMm !== "number" || !(g.thicknessMm > 0))) return `graphics[${i}].thicknessMm は正の数値である必要があります`;
      if (g.cornerRadiusMm !== undefined && (typeof g.cornerRadiusMm !== "number" || !(g.cornerRadiusMm >= 0))) return `graphics[${i}].cornerRadiusMm は 0 以上の数値である必要があります`;
    }
  }
  return null;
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

/** 受付ログを読み、受付済み番号を重複なしで返す（受付画面の「印刷済み」バッジ用・2026-12-30）。
 *  正はログ（永続）。DO #seen キャッシュは再起動で消えるため、バッジはログ基準にする。 */
export async function readCheckinNumbers(
  sa: ServiceAccount,
  spreadsheetId: string,
): Promise<string[]> {
  try {
    const rows = await getValues(sa, spreadsheetId, `${LOG_SHEET}!2:3000`);
    const nums = rows.map((r) => String(r[0] ?? "").trim()).filter(Boolean);
    return [...new Set(nums)];
  } catch {
    return []; // ログ未作成・読み取り失敗 → 記録なしとして扱う
  }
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

/** 表示列（無ければ全列）の部分一致検索 — QR 不在時の SCAN 一覧用（最大20件）。
 *  filters（チップ）: filterColumns の distinct 値との完全一致で絞り込む
 *  （複数値＝OR・query とは AND 結合・2026-12-29 受付チップの選択/解除対応） */
export async function searchParticipants(
  sa: ServiceAccount,
  spreadsheetId: string,
  mapping: LedgerMapping,
  query: string,
  filters?: string[],
): Promise<{ headers: string[]; row: string[] }[]> {
  const { headers, rows } = await readSheetRows(sa, spreadsheetId, mapping);
  const q = query.trim().toLowerCase();
  // 絞り込み値（チップ）: filterColumns の distinct 値との完全一致（複数選択＝OR）
  const filterVals = (filters ?? []).map((s) => s.trim()).filter((s) => s !== "");
  // 検索対象: 表示列 ＋ 番号/キー列 ＋ 絞り込み列（カテゴリ・所属など）。
  // displayColumns に番号列・カテゴリ列が無くて見えない事態を防ぐ（受付画面の
  // 「番号入力」「カテゴリチップ」で見つけられるように・2026-12-28 受付機能）。
  const extraCols = [mapping.numberColumn, mapping.keyColumn, ...mapping.filterColumns];
  const baseCols = mapping.displayColumns.length > 0 ? mapping.displayColumns : headers;
  const cols = [...new Set([...baseCols, ...extraCols])]
    .map((c) => headers.indexOf(c))
    .filter((i) => i >= 0);
  // 絞り込み列の列インデックス（チップの完全一致絞り込みに使用）
  const filterIdx = mapping.filterColumns.map((c) => headers.indexOf(c)).filter((i) => i >= 0);
  const out: { headers: string[]; row: string[] }[] = [];
  for (const row of rows) {
    // チップ絞り込み: filters が非空なら絞り込み列の値が少なくとも1つ filters に含まれること
    if (filterVals.length > 0) {
      const rowVals = filterIdx.map((i) => (row[i] ?? "").trim());
      if (!rowVals.some((v) => filterVals.includes(v))) continue;
    }
    // キーワード: 部分一致（空ならスキップ＝全件/チップ絞り込み結果を出す）
    if (q !== "" && !cols.some((i) => (row[i] ?? "").toLowerCase().includes(q))) continue;
    out.push({ headers, row });
    if (out.length >= 20) break;
  }
  return out;
}

/** メンバー1人（受付番号 or 氏名断片）を起点に、そのグループ（groupColumn 同一値）の全員を返す。
 *  代表者受付用（2026-12-29）: 同伴者まとめを「メンバー1人特定 → グループ全員」で可能にする。
 *  番号完全一致を優先。だめなら表示/番号/キー/絞り込み/グループ列の部分一致（searchParticipants と同じ対象）。
 *  グループ列未設定は呼び出し側（index.ts）で 400。該当者不在・グループ値空は null。 */
export async function findGroupMembers(
  sa: ServiceAccount,
  spreadsheetId: string,
  mapping: LedgerMapping,
  identifier: string,
): Promise<{ group: string; members: { number: string; fields: Record<string, string> }[] } | null> {
  const { headers, rows } = await readSheetRows(sa, spreadsheetId, mapping);
  const numIdx = headers.indexOf(mapping.numberColumn);
  if (numIdx < 0) {
    throw new LedgerError(
      `番号列 '${mapping.numberColumn}' が '${mapping.sheetName}' のヘッダーに見当たりません（MAPPER の設定を確認）`,
      400,
    );
  }
  const grpIdx = headers.indexOf(mapping.groupColumn);
  if (grpIdx < 0) {
    throw new LedgerError(
      `グループ列 '${mapping.groupColumn}' が '${mapping.sheetName}' のヘッダーに見当たりません（MAPPER の設定を確認）`,
      400,
    );
  }
  const target = identifier.trim();
  if (!target) return null;
  // ① 番号完全一致（QR スキャンの番号・直接入力の番号を最優先）
  let seed = -1;
  for (let i = 0; i < rows.length; i++) {
    if ((rows[i][numIdx] ?? "").trim() === target) {
      seed = i;
      break;
    }
  }
  // ② 部分一致（番号で引けなかったとき: 氏名断片など。searchParticipants と同じ検索対象）
  if (seed < 0) {
    const q = target.toLowerCase();
    const cols = [...new Set([...mapping.displayColumns, mapping.numberColumn, mapping.keyColumn, ...mapping.filterColumns, mapping.groupColumn])]
      .map((c) => headers.indexOf(c))
      .filter((i) => i >= 0);
    for (let i = 0; i < rows.length; i++) {
      if (cols.some((ci) => (rows[i][ci] ?? "").toLowerCase().includes(q))) {
        seed = i;
        break;
      }
    }
  }
  if (seed < 0) return null; // 該当者なし
  const group = (rows[seed][grpIdx] ?? "").trim();
  if (!group) return null; // そのメンバーはグループ未所属（グループ列が空）
  // 同じグループ値（完全一致・trim 済み）の全員を返す
  const fieldCols = [...new Set([...mapping.displayColumns, ...mapping.printColumns])];
  const members: { number: string; fields: Record<string, string> }[] = [];
  for (const row of rows) {
    if ((row[grpIdx] ?? "").trim() !== group) continue;
    const fields: Record<string, string> = {};
    for (const col of fieldCols) {
      const i = headers.indexOf(col);
      if (i >= 0) fields[col] = row[i] ?? "";
    }
    members.push({ number: (row[numIdx] ?? "").trim(), fields });
  }
  return { group, members };
}

/** 受付画面の絞り込み（ narrowed ）候補: filterColumns（カテゴリ・所属など）の distinct 値を返す。
 *  filterColumns 空＝空オブジェクト（チップなし）。各列 最大50件（チップ溢れ防止・「選択肢が多すぎる」対策） */
export async function readFilterValues(
  sa: ServiceAccount,
  spreadsheetId: string,
  mapping: LedgerMapping,
): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  if (mapping.filterColumns.length === 0) return out;
  const { headers, rows } = await readSheetRows(sa, spreadsheetId, mapping);
  for (const col of mapping.filterColumns) {
    const idx = headers.indexOf(col);
    if (idx < 0) continue;
    const seen = new Set<string>();
    const vals: string[] = [];
    for (const row of rows) {
      const v = (row[idx] ?? "").trim();
      if (v && !seen.has(v)) {
        seen.add(v);
        vals.push(v);
        if (vals.length >= 50) break;
      }
    }
    out[col] = vals;
  }
  return out;
}