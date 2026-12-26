/**
 * 役員認証（Supabase JWT 検証・hinogaku tenant membership 照合）
 *
 * 設計（docs/auth-login-design.md 準拠・2026-12-25 確定）:
 * - 基盤は slack2mail と同一 Supabase プロジェクト（SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY は vars）。
 * - 役員 = 既存 `hinogaku` tenant の tenant_users 会員（VMS_TENANT_SLUG 定数・将来の多 tenant 化に備える）。
 * - 検証方式:
 *   1. プロジェクトの JWKS（auth/v1/.well-known/jwks.json）で署名検証
 *      （そのプロジェクトの公開鍵でのみ検証できるため「発行元証明」になる。iss は緩く扱う）
 *   2. membership 照合は **ユーザー自身の access_token + RLS**（tenant_users_self_select）で行う。
 *      service role キーは使わない（最小権限）。非会員は join（tenants RLS）で行が返らず検出できる。
 * - node:crypto を使う（workerd の WebCrypto importKey("spki") は SA 鍵で実績あり不全。JWK 経由の
 *   createPublicKey は node:crypto で行う）。
 */

import crypto from "node:crypto";

/** VMS のデータスコープ tenant（簡易設計: hinogaku 固定。多 tenant 化時はここを引数化する） */
export const VMS_TENANT_SLUG = "hinogaku";

export interface OfficerIdentity {
  email: string;
  sub: string;
}

export type OfficerCheck =
  | { ok: true; identity: OfficerIdentity }
  | { ok: false; reason: "invalid" | "expired" | "not-member"; detail?: string };

interface JwkKey {
  kid?: string;
  kty: string;
  alg?: string;
  n?: string;
  e?: string;
  crv?: string;
  x?: string;
  y?: string;
}

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/** JWKS 缓存（1 時間 TTL・isolate メモリ・プロジェクト URL ごとに1本） */
const jwksCaches = new Map<string, { keys: JwkKey[]; expiresAt: number }>();

async function getJwks(supabaseUrl: string): Promise<JwkKey[]> {
  const cached = jwksCaches.get(supabaseUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.keys;
  const res = await fetch(`${supabaseUrl}/auth/v1/.well-known/jwks.json`);
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  const json = (await res.json()) as { keys: JwkKey[] };
  const entry = { keys: json.keys, expiresAt: Date.now() + 60 * 60_000 };
  jwksCaches.set(supabaseUrl, entry);
  return entry.keys;
}

/** 署名検証（RS256 本体・ES256 は raw→DER 変換して対応）。不正な header JSON は false。 */
function verifySignature(headerJson: string, signingInput: string, sigB64: string, keys: JwkKey[]): boolean {
  let hdr: { kid?: string; alg?: string };
  try {
    hdr = JSON.parse(headerJson);
  } catch {
    return false; // header が JSON でない = 不正な JWT
  }
  const jwk = keys.find((k) => (hdr.kid ? k.kid === hdr.kid : true));
  if (!jwk) return false;
  const data = Buffer.from(signingInput, "utf8");
  const sig = b64urlDecode(sigB64);
  if (jwk.kty === "RSA") {
    const pub = crypto.createPublicKey({ key: { kty: "RSA", n: jwk.n!, e: jwk.e! }, format: "jwk" });
    return crypto.verify("RSA-SHA256", data, pub, sig);
  }
  if (jwk.kty === "EC" && jwk.crv === "P-256") {
    // JWT の ES256 署名は raw(r||s 64byte)。node は DER を要求するため変換する。
    const pub = crypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x!, y: jwk.y! }, format: "jwk" });
    const der = rawToDer(sig);
    return der ? crypto.verify("sha256", data, pub, der) : false;
  }
  return false;
}

/** raw(r||s) → DER(SEQUENCE{INTEGER r, INTEGER s}) 変換 */
function rawToDer(raw: Buffer): Buffer | null {
  if (raw.length !== 64) return null;
  const intDer = (b: Buffer): Buffer => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++; // 先頭ゼロ除去
    let v = b.subarray(i);
    if (v[0] & 0x80) v = Buffer.concat([Buffer.from([0]), v]); // 符号ビット防止
    const len = v.length;
    const lenBuf = len < 128 ? Buffer.from([len]) : Buffer.concat([Buffer.from([0x81, len])]);
    return Buffer.concat([Buffer.from([0x02]), lenBuf, v]);
  };
  const r = intDer(raw.subarray(0, 32));
  const s = intDer(raw.subarray(32, 64));
  const content = Buffer.concat([r, s]);
  const seqLen = content.length < 128 ? Buffer.from([content.length]) : Buffer.concat([Buffer.from([0x81, content.length])]);
  return Buffer.concat([Buffer.from([0x30]), seqLen, content]);
}

/**
 * Supabase access_token を検証し、hinogaku tenant の会員なら identity を返す。
 * membership 照合はユーザー自身のトークン+RLS で行う（service role 不使用）。
 */
export async function checkOfficer(
  token: string,
  env: { SUPABASE_URL?: string; SUPABASE_PUBLISHABLE_KEY?: string },
): Promise<OfficerCheck> {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return { ok: false, reason: "invalid", detail: "SUPABASE_URL/KEY 未設定" };

  // JWT 形状チェック
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "invalid", detail: "JWT ではありません" };
  const [headerB64, payloadB64, sigB64] = parts;

  let keys: JwkKey[];
  try {
    keys = await getJwks(url);
  } catch (err) {
    return { ok: false, reason: "invalid", detail: `JWKS 取得失敗: ${String(err)}` };
  }

  const headerJson = b64urlDecode(headerB64).toString("utf8");
  if (!verifySignature(headerJson, `${headerB64}.${payloadB64}`, sigB64, keys)) {
    return { ok: false, reason: "invalid", detail: "署名検証失敗" };
  }

  let payload: {
    sub?: string;
    email?: string;
    exp?: number;
    iss?: string;
    role?: string;
  };
  try {
    payload = JSON.parse(b64urlDecode(payloadB64).toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid", detail: "payload JSON が不正" };
  }
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp !== undefined && payload.exp < now) return { ok: false, reason: "expired" };
  // iss はプロジェクト URL 系であれば許容（厳密一致はバージョン差分に弱いため）
  if (payload.iss && !payload.iss.startsWith(url.replace(/\/$/, ""))) {
    return { ok: false, reason: "invalid", detail: `iss 不一致: ${payload.iss}` };
  }
  if (!payload.email) return { ok: false, reason: "invalid", detail: "email クレームなし" };

  // membership 照合: ユーザー自身のトークンで PostgREST（RLS tenant_users_self_select が効く）
  try {
    const qs = new URLSearchParams({
      select: "tenant_id,tenants!inner(slug)",
      "tenants.slug": `eq.${VMS_TENANT_SLUG}`,
    });
    const res = await fetch(`${url}/rest/v1/tenant_users?${qs.toString()}`, {
      headers: { apikey: key, Authorization: `Bearer ${token}` },
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: "invalid", detail: `membership 照合拒否: ${res.status}` };
    }
    const rows = (await res.json()) as { tenant_id: string; tenants?: { slug: string }[] }[];
    if (!Array.isArray(rows) || rows.length === 0) {
      return { ok: false, reason: "not-member", detail: `${VMS_TENANT_SLUG} tenant の会員ではありません` };
    }
    return { ok: true, identity: { email: payload.email, sub: payload.sub ?? "" } };
  } catch (err) {
    return { ok: false, reason: "invalid", detail: `membership 照合失敗: ${String(err)}` };
  }
}

/**
 * スキャン担当（M5・hinotike）の JWT を検証する（docs/auth-login-design.md §実装要素 2）。
 *
 * 認可は **hinotike 側のものをそのまま信頼**する方針（2026-12-25 確定・2026-12-26 実装）:
 * - 署名検証: hinotike の Supabase プロジェクト（HINOTIKE_SUPABASE_URL）の JWKS でのみ検証できる
 *   → 「そのプロジェクトが発行したトークン」であることの証明になる（iss は緩く扱う）。
 * - 登録判定: hinotike の requireRegisteredUser と同じ `is_registered_user()` RPC を
 *   **本人のトークン+RLS** で呼ぶ（service role 不使用・revoke も反映される）。
 *   membership 照合と同じ「他人の権限で読めない」構造。
 */
export type ScannerCheck =
  | { ok: true; identity: OfficerIdentity }
  | { ok: false; reason: "invalid" | "expired" | "not-registered"; detail?: string };

export async function checkScanner(
  token: string,
  env: { HINOTIKE_SUPABASE_URL?: string; HINOTIKE_SUPABASE_PUBLISHABLE_KEY?: string },
): Promise<ScannerCheck> {
  const url = env.HINOTIKE_SUPABASE_URL;
  const key = env.HINOTIKE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return { ok: false, reason: "invalid", detail: "HINOTIKE_SUPABASE_URL/KEY 未設定" };

  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "invalid", detail: "JWT ではありません" };
  const [headerB64, payloadB64, sigB64] = parts;

  let keys: JwkKey[];
  try {
    keys = await getJwks(url);
  } catch (err) {
    return { ok: false, reason: "invalid", detail: `JWKS 取得失敗: ${String(err)}` };
  }

  const headerJson = b64urlDecode(headerB64).toString("utf8");
  if (!verifySignature(headerJson, `${headerB64}.${payloadB64}`, sigB64, keys)) {
    return { ok: false, reason: "invalid", detail: "署名検証失敗" };
  }

  let payload: { sub?: string; email?: string; exp?: number; iss?: string };
  try {
    payload = JSON.parse(b64urlDecode(payloadB64).toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid", detail: "payload JSON が不正" };
  }
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp !== undefined && payload.exp < now) return { ok: false, reason: "expired" };
  // iss はプロジェクト URL 系であれば許容（checkOfficer と同じ緩い扱い）
  if (payload.iss && !payload.iss.startsWith(url.replace(/\/$/, ""))) {
    return { ok: false, reason: "invalid", detail: `iss 不一致: ${payload.iss}` };
  }
  if (!payload.email) return { ok: false, reason: "invalid", detail: "email クレームなし" };

  // 登録判定: hinotike の is_registered_user() を本人トークン+RLS で呼ぶ
  try {
    const res = await fetch(`${url}/rest/v1/rpc/is_registered_user`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: "invalid", detail: `登録照合拒否: ${res.status}` };
    }
    if (!res.ok) {
      return { ok: false, reason: "invalid", detail: `登録照合失敗: ${res.status}` };
    }
    const registered = (await res.json()) as boolean;
    if (!registered) {
      return { ok: false, reason: "not-registered", detail: "hinotike の利用者として登録されていません" };
    }
    return { ok: true, identity: { email: payload.email, sub: payload.sub ?? "" } };
  } catch (err) {
    return { ok: false, reason: "invalid", detail: `登録照合失敗: ${String(err)}` };
  }
}