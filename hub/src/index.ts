/**
 * HUB — Cloudflare Workers エントリポイント
 *
 * 公開ルート:
 *   GET  /                    ランディング（役員ログイン・operation 選択・静的ページ）
 *   GET  /mapper              MAPPER 管理画面（列割当 UI・静的ページ）
 *   GET  /designer            DESIGNER 券面デザイン作成画面（静的ページ・2026-12-26 P2）
 *   GET  /enroll              ENROLL 当日登録（静的ページ）
 *   GET  /catalog             catalog メンテ画面（静的ページ）
 *   GET  /api/whoami          認証状況（HUB_TOKEN or 役員 JWT）
 *   GET  /api/ledger/catalog  カタログ帳簿の一覧（イベント→Spreadsheet 対応）
 *   POST /api/ledger/catalog  catalog 行の upsert（役員 or トークン）
 *   GET  /api/ledger/headers  LEDGER の全シート先頭行を検出（?event=<code> でカタログ解決）
 *   GET  /api/mapping         名簿の「設定」タブからマッピング読取（?event=<code>）
 *   POST /api/mapping         マッピングを名簿の「設定」タブへ書込（?event=<code>）
 *   GET  /api/designs         券面デザイン一覧（catalog 帳簿 "designs" タブ）
 *   POST /api/designs         デザイン upsert（validateDesign 通す・"designs" タブへ）
 *   DELETE /api/designs?id=   デザイン削除
 *   POST /api/designs/test    サンプル fields＋design をイベント印刷キューへ投入（テスト印刷）
 *   ANY  /api/event/:eventId/*  EventRoom DO への仲介（M3/M4 で Scan・Runner が利用）
 *   GET  /api/health          稼働確認
 *
 * 認証（2026-12-25 刷新・docs/auth-login-design.md 準拠）:
 *   - 管理系 API・ページ: HUB_TOKEN（移行期間 fallback・マシン用）または
 *     役員 JWT（slack2mail Supabase・hinogaku tenant membership・src/auth.ts）。
 *   - イベント系 API（/api/event/*）: HUB_TOKEN（RUNNER・マシン用）に加え、
 *     **checkin/search は hinotike スキャン担当 JWT も受理**（M5・2026-12-26 実装:
 *     hinotike Supabase プロジェクトの JWKS 検証 + is_registered_user() RPC・src/auth.ts）。
 *     印刷キュー等の DO 中継 route はトークンのまま（券面データ＝氏名を含むため）。
 *     例外的に **enroll は役員操作 → 役員 JWT も受理**（2026-12-25）。
 *     hinotike（ブラウザ）からの直結のため /api/event/* は CORS 対応（SCAN_CORS_ORIGINS）。
 */

import {
  detectHeaders,
  readCatalog,
  writeCatalogRow,
  deleteCatalogRow,
  readMapping,
  writeMapping,
  getValues,
  ensureReceptionLog,
  appendCheckinLog,
  readCheckinNumbers,
  appendValues,
  deleteRowsByPrefix,
  clearValues,
  findParticipantByNumber,
  searchParticipants,
  readFilterValues,
  findGroupMembers,
  readDesigns,
  writeDesign,
  deleteDesign,
  validateDesign,
  LedgerError,
  type ServiceAccount,
  type LedgerMapping,
  type TicketDesign,
} from "./sheets";
import { checkOfficer, checkScanner, VMS_TENANT_SLUG } from "./auth";
import { MAPPER_HTML } from "./mapper-ui";
import { DESIGNER_HTML } from "./designer-ui";
import { ENROLL_HTML } from "./enroll-ui";
import { LANDING_HTML } from "./landing-ui";
import { CATALOG_HTML } from "./catalog-ui";
export { EventRoom } from "./event-room";

interface Env {
  EVENT_ROOM: DurableObjectNamespace;
  HUB_TOKEN?: string;
  GOOGLE_CLIENT_EMAIL?: string;
  GOOGLE_PRIVATE_KEY?: string;
  SPREADSHEET_ID?: string;
  /** カタログ帳簿（イベント→Spreadsheet の対応表）。未設定なら SPREADSHEET_ID を直接使用 */
  CATALOG_SPREADSHEET_ID?: string;
  /** slack2mail と同一の Supabase プロジェクト（役員認証・公開鍵のみ・secret ではない） */
  SUPABASE_URL?: string;
  SUPABASE_PUBLISHABLE_KEY?: string;
  /** hinotike の Supabase プロジェクト（M5 スキャン担当 JWT の検証用・公開鍵のみ） */
  HINOTIKE_SUPABASE_URL?: string;
  HINOTIKE_SUPABASE_PUBLISHABLE_KEY?: string;
  /** hinotike 発行 JWT を受理するスキャン API の CORS 許可 Origin（カンマ区切り） */
  SCAN_CORS_ORIGINS?: string;
}

/** カタログ解決の缓存（isolate メモリ・5分 TTL） */
let catalogCache: { entries: { eventCode: string; spreadsheetId: string; title: string; status: string }[]; expiresAt: number } | null = null;

function unauthorized(): Response {
  return Response.json({ error: "unauthorized" }, { status: 401 });
}

/** 認証通過者の情報（役員 JWT なら email・トークンなら via のみ） */
interface AuthWho {
  email?: string;
  via: "token" | "jwt";
}

/**
 * 管理系 API のゲート: HUB_TOKEN（移行期間 fallback・マシン用）または
 * 役員 JWT（slack2mail Supabase・hinogaku tenant membership）。
 */
async function requireAuth(request: Request, env: Env): Promise<AuthWho | Response> {
  const auth = request.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return unauthorized();
  const token = auth.slice(7).trim();
  if (env.HUB_TOKEN && token === env.HUB_TOKEN) return { via: "token" };
  // JWT 形状（3分割）なら役員検証 Attempt
  if (token.split(".").length === 3) {
    const chk = await checkOfficer(token, env);
    if (chk.ok) return { email: chk.identity.email, via: "jwt" };
    return Response.json(
      {
        error: chk.reason === "not-member" ? `${VMS_TENANT_SLUG} テナントの会員ではありません` : "unauthorized",
        reason: chk.reason,
        detail: chk.detail,
      },
      { status: chk.reason === "not-member" ? 403 : 401 },
    );
  }
  return unauthorized();
}

/**
 * スキャン系 API（checkin/search）の CORS（M5・2026-12-26）。
 * hinotike（ブラウザ）から直接叩くため preflight と応答ヘッダーが必要。
 * 許可 Origin は SCAN_CORS_ORIGINS（カンマ区切り・未設定なら既定の hinotike 本番ホスト）。
 * RUNNER（Node・CORS なし）には影響しない。
 */
const DEFAULT_SCAN_CORS_ORIGINS = ["https://hinotike.hinogakuenpta.org"];

function scanCorsOrigin(env: Env, request: Request): string | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null; // 同一オリジン/非ブラウザ（RUNNER 等）はヘッダー不要
  const allowed = (env.SCAN_CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const list = allowed.length > 0 ? allowed : DEFAULT_SCAN_CORS_ORIGINS;
  return list.includes(origin) ? origin : null;
}

function corsHeadersFor(env: Env, request: Request): Record<string, string> {
  const origin = scanCorsOrigin(env, request);
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Vary": "Origin",
  };
}

/** 応答に（許可 Origin のときだけ）CORS ヘッダーを付けて返す */
function withCors(res: Response, env: Env, request: Request): Response {
  const headers = corsHeadersFor(env, request);
  if (Object.keys(headers).length === 0) return res;
  const patched = new Response(res.body, res);
  for (const [k, v] of Object.entries(headers)) patched.headers.set(k, v);
  return patched;
}

/**
 * イベント系 API のゲート（M5 刷新・2026-12-26）:
 * - HUB_TOKEN（RUNNER・マシン用）は従来どおり全イベント API で受理
 * - **checkin/search は hinotike スキャン担当 JWT も受理**（hinotike プロジェクトの JWKS 検証
 *   + is_registered_user() RPC による登録判定。docs/auth-login-design.md §実装要素 2）。
 *   ※ 印刷キュー等の DO 中継 route にはスキャン JWT を通さない（券面データ＝氏名を含むため）。
 */
async function requireEventAuth(request: Request, env: Env, isScanPath: boolean): Promise<AuthWho | Response> {
  const auth = request.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return unauthorized();
  const token = auth.slice(7).trim();
  if (env.HUB_TOKEN && token === env.HUB_TOKEN) return { via: "token" };
  if (isScanPath && token.split(".").length === 3) {
    const chk = await checkScanner(token, env);
    if (chk.ok) return { email: chk.identity.email, via: "jwt" };
    return Response.json(
      {
        error: chk.reason === "not-registered" ? "hinotike の利用者として登録されていません" : "unauthorized",
        reason: chk.reason,
        detail: chk.detail,
      },
      { status: chk.reason === "not-registered" ? 403 : 401 },
    );
  }
  return unauthorized();
}

function serviceAccount(env: Env): ServiceAccount | null {
  if (!env.GOOGLE_CLIENT_EMAIL || !env.GOOGLE_PRIVATE_KEY) return null;
  return {
    client_email: env.GOOGLE_CLIENT_EMAIL,
    // wrangler secret は改行がエスケープされることがあるため復元する
    private_key: env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  };
}

/** イベントコードから今回使う Spreadsheet ID を解決する（カタログ→SPREADSHEET_ID 順） */
async function resolveLedgerId(
  env: Env,
  sa: ServiceAccount,
  eventCode?: string,
): Promise<string | null> {
  if (env.CATALOG_SPREADSHEET_ID) {
    if (!catalogCache || catalogCache.expiresAt < Date.now()) {
      const entries = await readCatalog(sa, env.CATALOG_SPREADSHEET_ID);
      catalogCache = { entries, expiresAt: Date.now() + 5 * 60_000 };
    }
    const hit = catalogCache.entries.find((e) => e.eventCode === eventCode);
    if (hit) return hit.spreadsheetId;
    if (!eventCode) {
      // コード指定なし: open（または未設定）の行が1件だけならそれを採用
      const open = catalogCache.entries.filter((e) => e.status === "open" || e.status === "");
      return open.length === 1 ? open[0].spreadsheetId : null;
    }
  }
  return env.SPREADSHEET_ID ?? null;
}

// イベント名（catalog の title）を解決する（2026-12-27）。券面の「イベント由来の固定表示」用システム項目。
// catalogCache を共有（resolveLedgerId と同じ 5 分 TTL）。catalog 未設定・sa 無・code 無は "" 。
async function resolveEventTitle(
  env: Env,
  sa: ServiceAccount | null,
  eventCode?: string,
): Promise<string> {
  if (!env.CATALOG_SPREADSHEET_ID || !eventCode || !sa) return "";
  if (!catalogCache || catalogCache.expiresAt < Date.now()) {
    const entries = await readCatalog(sa, env.CATALOG_SPREADSHEET_ID);
    catalogCache = { entries, expiresAt: Date.now() + 5 * 60_000 };
  }
  const hit = catalogCache.entries.find((e) => e.eventCode === eventCode);
  return hit?.title ?? "";
}

// 券面デザインの解決（P3・2026-12-27）: mapping の printDesign（id）を designs タブから
// 読む（readDesigns の cache 経由）。未設定・非発見・読取失敗は undefined ＝ RUNNER 既定
// のデザインを使う（欠損で印刷全体を落とさない・§4.2 の方針）。
async function resolveTicketDesign(
  env: Env,
  sa: ServiceAccount,
  designId?: string,
): Promise<TicketDesign | undefined> {
  if (!designId) return undefined;
  const sheetId = env.CATALOG_SPREADSHEET_ID ?? env.SPREADSHEET_ID;
  if (!sheetId) return undefined;
  try {
    const designs = await readDesigns(sa, sheetId);
    const hit = designs.find((d) => d.id === designId);
    if (!hit) console.log(`design not found: ${designId} (RUNNER 既定にフォールバック)`);
    return hit;
  } catch (err) {
    console.log(`designs read failed: ${String(err)} (RUNNER 既定にフォールバック)`);
    return undefined;
  }
}

async function handle(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return Response.json({
        ok: true,
        ledgerConfigured: !!serviceAccount(env) && (!!env.SPREADSHEET_ID || !!env.CATALOG_SPREADSHEET_ID),
      });
    }

    // MAPPER 管理画面（静的ページ・役員ログイン or トークンで API 呼び出し）
    if (url.pathname === "/mapper") {
      const html = MAPPER_HTML
        .replaceAll("__SUPABASE_URL__", env.SUPABASE_URL ?? "")
        .replaceAll("__SUPABASE_KEY__", env.SUPABASE_PUBLISHABLE_KEY ?? "");
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // ENROLL 当日登録ページ（静的ページ・役員ログイン or トークンで API 呼び出し）
    if (url.pathname === "/enroll") {
      const html = ENROLL_HTML
        .replaceAll("__SUPABASE_URL__", env.SUPABASE_URL ?? "")
        .replaceAll("__SUPABASE_KEY__", env.SUPABASE_PUBLISHABLE_KEY ?? "");
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // ランディング（役員ログイン・operation 選択）— Supabase 設定を注入して配信
    if (url.pathname === "/") {
      const html = LANDING_HTML
        .replaceAll("__SUPABASE_URL__", env.SUPABASE_URL ?? "")
        .replaceAll("__SUPABASE_KEY__", env.SUPABASE_PUBLISHABLE_KEY ?? "");
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // catalog メンテ画面（役員向け・ログイン必須）
    if (url.pathname === "/catalog") {
      const html = CATALOG_HTML
        .replaceAll("__SUPABASE_URL__", env.SUPABASE_URL ?? "")
        .replaceAll("__SUPABASE_KEY__", env.SUPABASE_PUBLISHABLE_KEY ?? "");
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // DESIGNER 券面デザイン作成画面（2026-12-26・P2）。designs タブの読み書き＋テスト印刷。
    // 認証は API 側（/api/designs）で requireAuth。ページ自体は静的配信。
    if (url.pathname === "/designer") {
      const html = DESIGNER_HTML
        .replaceAll("__SUPABASE_URL__", env.SUPABASE_URL ?? "")
        .replaceAll("__SUPABASE_KEY__", env.SUPABASE_PUBLISHABLE_KEY ?? "");
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    // 認証状況（ページ側がログイン状態の表示に使用）
    if (url.pathname === "/api/whoami") {
      const auth = request.headers.get("Authorization") ?? "";
      if (!auth.startsWith("Bearer ")) return unauthorized();
      const token = auth.slice(7).trim();
      if (env.HUB_TOKEN && token === env.HUB_TOKEN) return Response.json({ via: "token" });
      if (token.split(".").length === 3) {
        const chk = await checkOfficer(token, env);
        if (chk.ok) return Response.json({ via: "jwt", email: chk.identity.email, tenant: VMS_TENANT_SLUG });
        return Response.json(
          {
            error: chk.reason === "not-member" ? `${VMS_TENANT_SLUG} テナントの会員ではありません` : "unauthorized",
            reason: chk.reason,
            detail: chk.detail,
          },
          { status: chk.reason === "not-member" ? 403 : 401 },
        );
      }
      return unauthorized();
    }

    // 認証ゲート（2026-12-25 刷新・2026-12-26 M5 追加）:
    // - イベント系 API（/api/event/*）: HUB_TOKEN（RUNNER・マシン用）に加え、
    //   **checkin/search は hinotike スキャン担当 JWT も受理**（M5・docs/auth-login-design.md）。
    //   例外的に enroll は役員操作 → 役員 JWT（requireAuth）のまま
    // - 管理系 API: HUB_TOKEN（移行期間 fallback）または役員 JWT
    // - CORS: hinotike（ブラウザ）からの checkin/search のため preflight(OPTIONS) を処理し、
    //   許可 Origin には応答ヘッダーを付ける（RUNNER は Origin を送らないので無影響）
    const isEventPath = url.pathname.startsWith("/api/event/");
    const isEnrollPath = /^\/api\/event\/[^/]+\/enroll$/.test(url.pathname);
    const isScanPath = /^\/api\/event\/[^/]+\/(checkin|search|group)$/.test(url.pathname);
    if (isEventPath && request.method === "OPTIONS") {
      // preflight は認証ヘッダーを運ばないため、Origin 許可の確認だけ行って返す
      const origin = scanCorsOrigin(env, request);
      if (!origin) return new Response(null, { status: 204 });
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Authorization, Content-Type",
          "Access-Control-Max-Age": "86400",
          "Vary": "Origin",
        },
      });
    }
    let officerEmail: string | undefined;
    let scannerEmail: string | undefined; // スキャン JWT 通過者（受付ログの監査用）
    if (isEventPath && !isEnrollPath) {
      const who = await requireEventAuth(request, env, isScanPath);
      if (who instanceof Response) return who; // CORS は最上位 fetch ラッパーでまとめて付与
      if (who.via === "jwt") scannerEmail = who.email;
    } else {
      const who = await requireAuth(request, env);
      if (who instanceof Response) return who;
      officerEmail = who.email;
    }

    /** ?event=/ ?spreadsheetId= から対象名簿を解決（失敗時は 503 レスポンス） */
    async function resolveTarget(): Promise<{ spreadsheetId: string; eventCode: string | null } | Response> {
      const sa = serviceAccount(env);
      if (!sa) {
        return Response.json(
          { error: "LEDGER not configured (GOOGLE_CLIENT_EMAIL / GOOGLE_PRIVATE_KEY)" },
          { status: 503 },
        );
      }
      const eventCode = url.searchParams.get("event") ?? undefined;
      const spreadsheetId =
        url.searchParams.get("spreadsheetId") ?? (await resolveLedgerId(env, sa, eventCode));
      if (!spreadsheetId) {
        return Response.json(
          {
            error: eventCode
              ? `イベント '${eventCode}' を解決できません（カタログに該当行がありません / CATALOG_SPREADSHEET_ID・SPREADSHEET_ID を設定してください）`
              : "LEDGER not configured (SPREADSHEET_ID または CATALOG_SPREADSHEET_ID)",
          },
          { status: 503 },
        );
      }
      return { spreadsheetId, eventCode: eventCode ?? null };
    }

    // カタログ帳簿（GET: 一覧・M2 / POST: 行の upsert・2026-12-25 catalog メンテ / DELETE: 行削除・同日）
    if (url.pathname === "/api/ledger/catalog") {
      const sa = serviceAccount(env);
      if (!sa || !env.CATALOG_SPREADSHEET_ID) {
        if (request.method === "POST" || request.method === "DELETE") {
          return Response.json({ error: "CATALOG_SPREADSHEET_ID 未設定（catalog モードではありません）" }, { status: 503 });
        }
        return Response.json({ entries: [], note: "CATALOG_SPREADSHEET_ID 未設定（SPREADSHEET_ID 直指定モード）" });
      }
      if (request.method === "DELETE") {
        // eventCode はクエリ優先（DELETE body は VMS 側の Nitro readBody が workerd で
        // クラッシュするため経由しない。2026-12-25 に実測・error 1101）。body は後方互換用。
        let eventCode = (url.searchParams.get("eventCode") ?? "").trim();
        if (!eventCode) {
          try {
            const body = (await request.json()) as { eventCode?: string };
            eventCode = (body.eventCode ?? "").trim();
          } catch {
            eventCode = "";
          }
        }
        if (!eventCode) {
          return Response.json({ error: "eventCode は必須です" }, { status: 400 });
        }
        try {
          const rowIndex = await deleteCatalogRow(sa, env.CATALOG_SPREADSHEET_ID, eventCode);
          catalogCache = null; // 削除直後に解決 cache を無効化
          console.log(`catalog deleted row ${rowIndex} by ${officerEmail ?? "token"}: ${eventCode}`);
          return Response.json({ ok: true, deletedRow: rowIndex, eventCode });
        } catch (err) {
          const e = err as LedgerError;
          return Response.json({ error: e.message, status: e.status ?? 500 }, { status: e.status ?? 500 });
        }
      }
      if (request.method === "POST") {
        let body: { eventCode?: string; spreadsheetId?: string; title?: string; status?: string };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ error: "invalid JSON body" }, { status: 400 });
        }
        const eventCode = (body.eventCode ?? "").trim();
        const spreadsheetId = (body.spreadsheetId ?? "").trim();
        const title = (body.title ?? "").trim();
        const status = (body.status ?? "").trim();
        if (!eventCode || !spreadsheetId) {
          return Response.json({ error: "eventCode と spreadsheetId は必須です" }, { status: 400 });
        }
        if (!/^[A-Za-z0-9_-]+$/.test(eventCode)) {
          return Response.json({ error: "eventCode は英数・ハイフン・アンダースコアのみ使用できます" }, { status: 400 });
        }
        if (status !== "" && status !== "open" && status !== "closed") {
          return Response.json({ error: "status は open / closed / 空 のみ使用できます" }, { status: 400 });
        }
        try {
          const result = await writeCatalogRow(sa, env.CATALOG_SPREADSHEET_ID, { eventCode, spreadsheetId, title, status });
          catalogCache = null; // 書込直後に解決 cache を無効化（5分待たせない）
          console.log(`catalog ${result} by ${officerEmail ?? "token"}: ${eventCode}`);
          return Response.json({ ok: true, result, entry: { eventCode, spreadsheetId, title, status } });
        } catch (err) {
          const e = err as LedgerError;
          return Response.json({ error: e.message, status: e.status ?? 500 }, { status: 500 });
        }
      }
      try {
        const entries = await readCatalog(sa, env.CATALOG_SPREADSHEET_ID);
        // catalog 帳簿自身の spreadsheet_id も返す（VMS /catalog の「開く」ボタン用）
        return Response.json({ entries, catalogSpreadsheetId: env.CATALOG_SPREADSHEET_ID });
      } catch (err) {
        const e = err as LedgerError;
        return Response.json({ error: e.message, status: e.status ?? 500 }, { status: 500 });
      }
    }

    if (url.pathname === "/api/ledger/headers") {
      const target = await resolveTarget();
      if (target instanceof Response) return target;
      const sa = serviceAccount(env)!;
      try {
        const headers = await detectHeaders(sa, target.spreadsheetId);
        return Response.json({ spreadsheetId: target.spreadsheetId, eventCode: target.eventCode, headers });
      } catch (err) {
        const e = err as LedgerError;
        return Response.json({ error: e.message, status: e.status ?? 500 }, { status: 500 });
      }
    }

    // 名簿マッピング読取（MAPPER の既存設定表示用）
    if (url.pathname === "/api/mapping" && request.method === "GET") {
      const target = await resolveTarget();
      if (target instanceof Response) return target;
      const sa = serviceAccount(env)!;
      try {
        const mapping = await readMapping(sa, target.spreadsheetId);
        return Response.json({ spreadsheetId: target.spreadsheetId, eventCode: target.eventCode, mapping });
      } catch (err) {
        const e = err as LedgerError;
        return Response.json({ error: e.message, status: e.status ?? 500 }, { status: 500 });
      }
    }

    // 名簿マッピング書込（MAPPER の保存先＝名簿の「設定」タブ）
    if (url.pathname === "/api/mapping" && request.method === "POST") {
      const target = await resolveTarget();
      if (target instanceof Response) return target;
      const sa = serviceAccount(env)!;
      let body: { mapping?: LedgerMapping };
      try {
        body = (await request.json()) as { mapping?: LedgerMapping };
      } catch {
        return Response.json({ error: "invalid JSON body" }, { status: 400 });
      }
      const m = body.mapping;
      if (!m || typeof m.sheetName !== "string" || typeof m.numberColumn !== "string" ||
          m.sheetName.trim() === "" || m.numberColumn.trim() === "") {
        return Response.json(
          { error: "mapping は { sheetName, numberColumn, keyColumn?, displayColumns?, printColumns?, filterColumns?, groupColumn?, printDesign? } が必要です" },
          { status: 400 },
        );
      }
      const normalized: LedgerMapping = {
        sheetName: m.sheetName.trim(),
        numberColumn: m.numberColumn.trim(),
        keyColumn: (typeof m.keyColumn === "string" ? m.keyColumn : m.numberColumn).trim() || m.numberColumn.trim(),
        displayColumns: Array.isArray(m.displayColumns) ? m.displayColumns.map((x) => String(x).trim()).filter(Boolean) : [],
        printColumns: Array.isArray(m.printColumns) ? m.printColumns.map((x) => String(x).trim()).filter(Boolean) : [],
        // 受付画面の絞り込み列（カテゴリ・所属など）: 空は空配列として正規化（チップなし）
        filterColumns: Array.isArray(m.filterColumns) ? m.filterColumns.map((x) => String(x).trim()).filter(Boolean) : [],
        // グループ（同伴者まとめ）列（2026-12-29）: 空は空文字として正規化（グループ機能なし）
        groupColumn: typeof m.groupColumn === "string" ? m.groupColumn.trim() : "",
        // 券面デザイン選択（P3・2026-12-27）: 空文字は未設定（RUNNER 既定）として正規化
        printDesign: typeof m.printDesign === "string" && m.printDesign.trim() !== "" ? m.printDesign.trim() : undefined,
      };
      try {
        await writeMapping(sa, target.spreadsheetId, normalized);
        console.log(`mapping write by ${officerEmail ?? "token"}: ${target.eventCode ?? target.spreadsheetId}`);
        return Response.json({ ok: true, spreadsheetId: target.spreadsheetId, eventCode: target.eventCode, mapping: normalized });
      } catch (err) {
        const e = err as LedgerError;
        return Response.json({ error: e.message, status: e.status ?? 500 }, { status: 500 });
      }
    }

    // ---- 券面デザイン（DESIGNER・2026-12-26 P2）----
    // 保管: catalog 帳簿の "designs" タブ（CATALOG_SPREADSHEET_ID 優先・なければ SPREADSHEET_ID）。
    // GET 一覧 / POST upsert（validateDesign 通す）/ DELETE?id= / POST test（印刷キューへサンプル job）
    // いずれも管理系 → 上で requireAuth 通過済み（officerEmail or token）。
    if (url.pathname === "/api/designs" || url.pathname === "/api/designs/test") {
      const sa = serviceAccount(env);
      if (!sa) return Response.json({ error: "LEDGER not configured" }, { status: 503 });
      const designsSheetId = env.CATALOG_SPREADSHEET_ID ?? env.SPREADSHEET_ID;
      if (!designsSheetId) {
        return Response.json({ error: "designs 保管先未設定（CATALOG_SPREADSHEET_ID / SPREADSHEET_ID）" }, { status: 503 });
      }

      if (url.pathname === "/api/designs/test") {
        if (request.method !== "POST") return Response.json({ error: "method not allowed" }, { status: 405 });
        let body: { eventId?: string; design?: TicketDesign };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ error: "invalid JSON body" }, { status: 400 });
        }
        const eventId = String(body.eventId ?? "").trim();
        if (!eventId) return Response.json({ error: "eventId は必須です" }, { status: 400 });
        const design = body.design;
        if (!design) return Response.json({ error: "design は必須です" }, { status: 400 });
        const verr = validateDesign(design);
        if (verr) return Response.json({ error: verr }, { status: 400 });
        // 印刷キューは DO（eventId 単位）。ledger 解決は不要（ enqueue のみ）。
        const now = new Date().toISOString();
        const sa = serviceAccount(env);
        const eventTitle = await resolveEventTitle(env, sa, eventId);
        const sampleFields: Record<string, string> = {
          よみがな: "ひらがなテスト",
          カテゴリ: "地域",
          受付番号: "001",
          窓口: "W-TEST",
          到着時刻: now,
          印刷時刻: now,
          イベント名: eventTitle || "(イベント名)",
          イベントコード: eventId,
        };
        const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(eventId));
        const enqueueRes = await stub.fetch(
          new Request("https://do.internal/enqueue", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fields: sampleFields, design }),
          }),
        );
        const enq = (await enqueueRes.json()) as { job?: { id: string; status: string } };
        console.log(`designer test print enqueued by ${officerEmail ?? "token"}: ${eventId}`);
        return Response.json({ ok: true, eventId, job: enq.job ?? null });
      }

      if (request.method === "GET") {
        try {
          const designs = await readDesigns(sa, designsSheetId);
          return Response.json({ designs });
        } catch (err) {
          const e = err as LedgerError;
          return Response.json({ error: e.message, status: e.status ?? 500 }, { status: e.status ?? 500 });
        }
      }
      if (request.method === "POST") {
        let body: { design?: TicketDesign };
        try {
          body = (await request.json()) as typeof body;
        } catch {
          return Response.json({ error: "invalid JSON body" }, { status: 400 });
        }
        const design = body.design;
        if (!design) return Response.json({ error: "design は必須です" }, { status: 400 });
        const verr = validateDesign(design);
        if (verr) return Response.json({ error: verr }, { status: 400 });
        try {
          const result = await writeDesign(sa, designsSheetId, design);
          console.log(`design ${result} by ${officerEmail ?? "token"}: ${design.id}`);
          return Response.json({ ok: true, result, design });
        } catch (err) {
          const e = err as LedgerError;
          return Response.json({ error: e.message, status: e.status ?? 500 }, { status: e.status ?? 500 });
        }
      }
      if (request.method === "DELETE") {
        const id = (url.searchParams.get("id") ?? "").trim();
        if (!id) return Response.json({ error: "id は必須です" }, { status: 400 });
        try {
          const rowIndex = await deleteDesign(sa, designsSheetId, id);
          console.log(`design deleted by ${officerEmail ?? "token"}: ${id} (row ${rowIndex})`);
          return Response.json({ ok: true, deletedRow: rowIndex, id });
        } catch (err) {
          const e = err as LedgerError;
          return Response.json({ error: e.message, status: e.status ?? 500 }, { status: e.status ?? 500 });
        }
      }
      return Response.json({ error: "method not allowed" }, { status: 405 });
    }

    // 一時 admin（M3 テストの seed/cleanup 用・HUB_TOKEN ゲート・検証後に除去）
    // op: append {values} / read / deleteByPrefix {prefix, column?}
    if (url.pathname === "/api/admin/rows") {
      const sa = serviceAccount(env);
      if (!sa) return Response.json({ error: "LEDGER not configured" }, { status: 503 });
      const eventCode = url.searchParams.get("event") ?? undefined;
      const spreadsheetId =
        url.searchParams.get("spreadsheetId") ?? (await resolveLedgerId(env, sa, eventCode));
      if (!spreadsheetId) return Response.json({ error: "resolve failed" }, { status: 503 });
      let body: { op?: string; sheetName?: string; values?: string[][]; prefix?: string; column?: number; range?: string };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return Response.json({ error: "invalid JSON body" }, { status: 400 });
      }
      const sheetName = body.sheetName ?? "";
      try {
        if (body.op === "append" && Array.isArray(body.values)) {
          await appendValues(sa, spreadsheetId, sheetName, body.values);
          return Response.json({ ok: true, appended: body.values.length });
        }
        if (body.op === "read") {
          const rows = await getValues(sa, spreadsheetId, `${sheetName}!1:1000`);
          return Response.json({ ok: true, values: rows });
        }
        if (body.op === "deleteByPrefix" && typeof body.prefix === "string") {
          const deleted = await deleteRowsByPrefix(sa, spreadsheetId, sheetName, body.prefix, body.column ?? 0);
          return Response.json({ ok: true, deleted });
        }
        // 一括クリア（1 サブリクエスト・大量行の cleanup 用。deleteByPrefix は行ごとに叩くため上限あり）
        if (body.op === "clearRange" && typeof body.range === "string") {
          await clearValues(sa, spreadsheetId, body.range);
          return Response.json({ ok: true, cleared: body.range });
        }
        return Response.json({ error: "unknown op" }, { status: 400 });
      } catch (err) {
        const e = err as LedgerError;
        return Response.json({ error: e.message, status: e.status ?? 500 }, { status: 500 });
      }
    }

    // POST /api/event/:eventId/checkin — 受付記録（M3）
    // 流れ: 照合(番号) → 冪等判定(DO claim) → 受付ログ追記(氏名なし) → 印刷キュー投入(DO)
    const checkinMatch = url.pathname.match(/^\/api\/event\/([^/]+)\/checkin$/);
    if (checkinMatch && request.method === "POST") {
      const eventId = checkinMatch[1];
      const sa = serviceAccount(env);
      if (!sa) {
        return Response.json({ error: "LEDGER not configured" }, { status: 503 });
      }
      const ledgerId = await resolveLedgerId(env, sa, eventId);
      if (!ledgerId) {
        return Response.json({ error: `イベント '${eventId}' を解決できません` }, { status: 503 });
      }
      const mapping = await readMapping(sa, ledgerId);
      if (!mapping) {
        return Response.json({ error: "マッピング未設定です。/mapper で列割当をしてください" }, { status: 503 });
      }
      let body: { number?: string; window?: string; reprint?: boolean };
      try {
        body = (await request.json()) as { number?: string; window?: string; reprint?: boolean };
      } catch {
        return Response.json({ error: "invalid JSON body" }, { status: 400 });
      }
      const number = String(body.number ?? "").trim();
      const windowNo = String(body.window ?? "").trim();
      if (!number) {
        return Response.json({ error: "number は必須です" }, { status: 400 });
      }

      // ① 照合: 番号列で参加者行を検索
      const match = await findParticipantByNumber(sa, ledgerId, mapping, number);
      if (!match) {
        return Response.json({ status: "unknown", number, message: "該当する申込番号がありません。要ヒアリング窓口へ誘導してください" });
      }

      // 券面・表示用のフィールド assembled（display + print 列の値）
      const fields: Record<string, string> = {};
      const allCols = [...new Set([...mapping.displayColumns, ...mapping.printColumns])];
      for (const col of allCols) {
        const i = match.headers.indexOf(col);
        if (i >= 0) fields[col] = match.row[i] ?? "";
      }

      // ② 冪等判定: DO のアトミック claim（同一番号の二重記録・二重印刷を防止）。
      //    reprint（意図的な再印刷・2026-12-30）はブロックを回避するが、claim は実行し続ける（#seen 整合のため）。
      const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(eventId));
      const claimRes = await stub.fetch(new Request(`https://do.internal/claim?id=${encodeURIComponent(number)}`));
      const claim = (await claimRes.json()) as { claimed?: boolean };
      if (!body.reprint && claim.claimed === false) {
        return Response.json({ status: "done", number, message: "記録済みです。「印刷済みです」と案内してください" });
      }

      // 窓口で処理した時刻（受付ログ・券面の 到着時刻/印刷時刻 で共有する）。
      // 印刷時刻は RUNNER stamp ではなく窓口処理時刻でよい（2026-12-26 ユーザー指定）。
      const nowIso = new Date().toISOString();

      // ③ 受付ログ追記（番号・日時・窓口・結果のみ。氏名は書かない。
      //    スキャン JWT 経由なら操作者の email を監査目的で5列目に添える。結果: recorded / reprint）
      const result = body.reprint ? "reprint" : "recorded";
      await ensureReceptionLog(sa, ledgerId);
      await appendCheckinLog(sa, ledgerId, scannerEmail ? [number, nowIso, windowNo, result, scannerEmail] : [number, nowIso, windowNo, result]);

      // イベント名（catalog title）をシステム項目として解決（券面のイベント由来固定表示用・2026-12-27）
      const eventTitle = await resolveEventTitle(env, sa, eventId);
      // 券面デザイン（P3・2026-12-27）: mapping の printDesign を解決して job に同梱。
      // 未設定・非発見は undefined のまま（JSON でキー省略＝RUNNER 既定で印刷）。
      const design = await resolveTicketDesign(env, sa, mapping.printDesign);
      // ④ 印刷キュー投入（券面スナップショットは DO メモリのみ・終了時破棄）
      const enqueueRes = await stub.fetch(
        new Request("https://do.internal/enqueue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            // 窓口＝誰が処理したか／到着時刻・印刷時刻＝窓口で処理した時刻／イベント名・コードは catalog 由来のシステム項目
            fields: { ...fields, 窓口: windowNo, 到着時刻: nowIso, 印刷時刻: nowIso, イベント名: eventTitle, イベントコード: eventId },
            design,
          }),
        }),
      );
      const enq = (await enqueueRes.json()) as { job?: { id: string; status: string } };

      return Response.json({
        status: "recorded",
        number,
        fields,
        job: enq.job ?? null,
        message: "記録しました。印刷完了まで少しお待ちください",
      });
    }

    // GET /api/event/:eventId/search?q= — QR 不在時の SCAN 一覧検索（M3）
    const searchMatch = url.pathname.match(/^\/api\/event\/([^/]+)\/search$/);
    if (searchMatch && request.method === "GET") {
      const eventId = searchMatch[1];
      const sa = serviceAccount(env);
      if (!sa) {
        return Response.json({ error: "LEDGER not configured" }, { status: 503 });
      }
      const ledgerId = await resolveLedgerId(env, sa, eventId);
      if (!ledgerId) {
        return Response.json({ error: `イベント '${eventId}' を解決できません` }, { status: 503 });
      }
      const mapping = await readMapping(sa, ledgerId);
      if (!mapping) {
        return Response.json({ error: "マッピング未設定です。/mapper で列割当をしてください" }, { status: 503 });
      }
      const q = url.searchParams.get("q") ?? "";
      // f=（カンマ区切り）: チップ絞り込み値（filterColumns 完全一致・複数可・2026-12-29）。空なら絞込なし。
      const filters = (url.searchParams.get("f") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");
      const matches = await searchParticipants(sa, ledgerId, mapping, q, filters);
      const out = matches.map(({ headers, row }) => {
        const nIdx = headers.indexOf(mapping.numberColumn);
        const rec: Record<string, string> = {};
        for (const col of mapping.displayColumns) {
          const i = headers.indexOf(col);
          if (i >= 0) rec[col] = row[i] ?? "";
        }
        return { number: nIdx >= 0 ? (row[nIdx] ?? "") : "", fields: rec };
      });
      return Response.json({ query: q, filters, matches: out });
    }

    // GET /api/event/:eventId/group?q=<メンバーの番号 or 氏名> — グループ（同伴者まとめ）全員の検索。
    // 代表者受付用（2026-12-29）: メンバー1人を起点に groupColumn 同一値の全員を返す。
    // hinotike スキャン・vms 受付の両方から直結（scan JWT または 役員/HUB_TOKEN を受理・isScanPath）。
    const groupMatch = url.pathname.match(/^\/api\/event\/([^/]+)\/group$/);
    if (groupMatch && request.method === "GET") {
      const eventId = groupMatch[1];
      const sa = serviceAccount(env);
      if (!sa) return Response.json({ error: "LEDGER not configured" }, { status: 503 });
      const ledgerId = await resolveLedgerId(env, sa, eventId);
      if (!ledgerId) return Response.json({ error: `イベント '${eventId}' を解決できません` }, { status: 503 });
      const mapping = await readMapping(sa, ledgerId);
      if (!mapping) return Response.json({ error: "マッピング未設定です。/mapper で列割当をしてください" }, { status: 503 });
      if (!mapping.groupColumn) {
        return Response.json(
          { error: "グループ列が未設定です。MAPPER で「グループ列」を指定してください（同伴者まとめ受付には必要）" },
          { status: 400 },
        );
      }
      const q = url.searchParams.get("q") ?? "";
      const result = await findGroupMembers(sa, ledgerId, mapping, q);
      if (!result) {
        return Response.json({ error: `「${q}」に一致する参加者、またはそのグループが見つかりません` }, { status: 404 });
      }
      // 印刷済み状態（DO #seen 冪等キャッシュ）を付与し、UI の「印刷済み」表示に使う
      const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(eventId));
      const seenRes = await stub.fetch(new Request("https://do.internal/seen-list"));
      const seenData = (await seenRes.json()) as { ids?: string[] };
      const seen = new Set(seenData.ids ?? []);
      const members = result.members.map((m) => ({ ...m, printed: seen.has(m.number) }));
      return Response.json({ group: result.group, members });
    }

    // POST /api/event/:eventId/enroll — 当日登録（M6）
    // 受付番号自動採番 → 名簿に行追加 → 印刷キュー投入 → 受付ログ追記（氏名なし）
    const enrollMatch = url.pathname.match(/^\/api\/event\/([^/]+)\/enroll$/);
    if (enrollMatch && request.method === "POST") {
      const eventId = enrollMatch[1];
      const sa = serviceAccount(env);
      if (!sa) return Response.json({ error: "LEDGER not configured" }, { status: 503 });
      const ledgerId = await resolveLedgerId(env, sa, eventId);
      if (!ledgerId) return Response.json({ error: `イベント '${eventId}' を解決できません` }, { status: 503 });
      const mapping = await readMapping(sa, ledgerId);
      if (!mapping) return Response.json({ error: "マッピング未設定です。/mapper で列割当をしてください" }, { status: 503 });

      let body: { values?: Record<string, string>; window?: string };
      try {
        body = (await request.json()) as { values?: Record<string, string>; window?: string };
      } catch {
        return Response.json({ error: "invalid JSON body" }, { status: 400 });
      }
      const input = body.values ?? {};
      const windowNo = String(body.window ?? "").trim();

      // 名簿の現行行を読み、ヘッダー＋既存番号を確認
      const rows = await getValues(sa, ledgerId, `${mapping.sheetName}!1:1000`);
      const headers = rows[0] ?? [];
      const numIdx = headers.indexOf(mapping.numberColumn);
      if (numIdx < 0) {
        return Response.json(
          { error: `番号列 '${mapping.numberColumn}' が '${mapping.sheetName}' にありません（MAPPER 設定を確認）` },
          { status: 400 },
        );
      }
      // 受付番号を自動採番（既存の末尾数字の最大値 +1・3 ゼルメ埋め）
      let max = 0;
      for (const r of rows.slice(1)) {
        const m = String(r[numIdx] ?? "").match(/(\d+)\s*$/);
        if (m) max = Math.max(max, parseInt(m[1], 10));
      }
      const number = String(max + 1).padStart(3, "0");

      // ヘッダー順に新行を構築（番号列は採番値・他は入力値または空）
      const row = headers.map((h, i) => (i === numIdx ? number : String(input[h] ?? "")));

      // 名簿に行を追加
      await appendValues(sa, ledgerId, mapping.sheetName, [row]);

      // 券面フィールド（表示＋印刷列）
      const fields: Record<string, string> = {};
      const allCols = [...new Set([...mapping.displayColumns, ...mapping.printColumns])];
      for (const col of allCols) {
        const i = headers.indexOf(col);
        if (i >= 0) fields[col] = row[i] ?? "";
      }

      // 窓口で処理した時刻（受付ログ・券面の 到着時刻/印刷時刻 で共有する）。
      // 印刷時刻は RUNNER stamp ではなく窓口処理時刻でよい（2026-12-26 ユーザー指定）。
      const nowIso = new Date().toISOString();

      // イベント名（catalog title）をシステム項目として解決（券面のイベント由来固定表示用・2026-12-27）
      const eventTitle = await resolveEventTitle(env, sa, eventId);
      // 券面デザイン（P3・2026-12-27）: mapping の printDesign を解決して job に同梱
      // （未設定・非発見は undefined＝RUNNER 既定。key 省略で RUNNER 側に届かない）。
      const design = await resolveTicketDesign(env, sa, mapping.printDesign);
      // 印刷キュー投入（DO）
      const stub = env.EVENT_ROOM.get(env.EVENT_ROOM.idFromName(eventId));
      // 番号を「受付済み」としても記録（checkin と整合・受付画面の「印刷済み」バッジ用・2026-12-28）
      await stub.fetch(new Request(`https://do.internal/claim?id=${encodeURIComponent(number)}`));
      const enqueueRes = await stub.fetch(
        new Request("https://do.internal/enqueue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fields: { ...fields, 窓口: windowNo, 到着時刻: nowIso, 印刷時刻: nowIso, イベント名: eventTitle, イベントコード: eventId }, design }),
        }),
      );
      const enq = (await enqueueRes.json()) as { job?: { id: string; status: string } };

      // 受付ログ追記（番号・日時・窓口・結果 のみ）
      await ensureReceptionLog(sa, ledgerId);
      await appendCheckinLog(sa, ledgerId, [number, nowIso, windowNo, "当日登録"]);

      return Response.json({ status: "enrolled", number, fields, job: enq.job ?? null });
    }

    // GET /api/event/:eventId/categories — 受付画面の絞り込み候補（カテゴリ・所属などの列の distinct 値・チップ化）。
    // filterColumns 未設定なら空オブジェクト（チップなし）。前端は typeahead・番号 direct 入りにフォールバック。
    const categoriesMatch = url.pathname.match(/^\/api\/event\/([^/]+)\/categories$/);
    if (categoriesMatch && request.method === "GET") {
      const eventId = categoriesMatch[1];
      const sa = serviceAccount(env);
      if (!sa) return Response.json({ error: "LEDGER not configured" }, { status: 503 });
      const ledgerId = await resolveLedgerId(env, sa, eventId);
      if (!ledgerId) return Response.json({ error: `イベント '${eventId}' を解決できません` }, { status: 503 });
      const mapping = await readMapping(sa, ledgerId);
      if (!mapping) return Response.json({ error: "マッピング未設定です。/mapper で列割当をしてください" }, { status: 503 });
      const values = await readFilterValues(sa, ledgerId, mapping);
      return Response.json({ columns: Object.keys(values), values });
    }

    // GET /api/event/:eventId/printed — 受付済み番号の一覧（受付画面の「印刷済み」バッジ表示用）。
    // 正は受付ログ（永続）。DO #seen キャッシュは再起動で消えるため、バッジはログ基準にする（2026-12-30）。
    const printedMatch = url.pathname.match(/^\/api\/event\/([^/]+)\/printed$/);
    if (printedMatch && request.method === "GET") {
      const eventId = printedMatch[1];
      const sa = serviceAccount(env);
      if (!sa) return Response.json({ numbers: [] });
      const ledgerId = await resolveLedgerId(env, sa, eventId);
      if (!ledgerId) return Response.json({ numbers: [] });
      const numbers = await readCheckinNumbers(sa, ledgerId);
      return Response.json({ numbers });
    }

    // /api/event/:eventId/... → EventRoom DO へ仲介
    const eventMatch = url.pathname.match(/^\/api\/event\/([^/]+)\/(.*)$/);
    if (eventMatch) {
      const eventId = eventMatch[1];
      const subPath = eventMatch[2];
      // /claim は内部専用（外部から番号を先取りさせないため遮断）
      if (subPath === "claim") {
        return Response.json({ error: "internal only" }, { status: 404 });
      }
      const id = env.EVENT_ROOM.idFromName(eventId);
      const stub = env.EVENT_ROOM.get(id);
      return stub.fetch(new Request(`https://do.internal/${subPath}${url.search}`, request));
    }

    return Response.json({ error: "not found" }, { status: 404 });
}

// 最上位の受け: 捕捉されなかった例外も JSON で返す（HTML エラーページを出さない）。
// 429/5xx（Sheets quota 超過など）は retry:true を付けてクライアント側の再試行を促す。
// /api/event/* の応答には（許可 Origin のときだけ）CORS ヘッダーを付ける（M5・hinotike 直結用）。
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const res = await handle(request, env);
      if (new URL(request.url).pathname.startsWith("/api/event/")) return withCors(res, env, request);
      return res;
    } catch (err) {
      const e = err instanceof LedgerError ? err : null;
      const status = e?.status ?? 500;
      const retry = status === 429 || status >= 500;
      return Response.json({ error: e?.message ?? String(err), retry }, { status });
    }
  },
};