# 認証設計メモ — 役員ログイン方式への移行（slack2mail 基盤の再利用）

状態: **議論のみ・未実装**（2026-12-24 方針確定 → 2026-12-25 role 分担・基盤再利用が確定）

## 確定した方向（2026-12-25 ユーザー確認）

1. **認証基盤は slack2mail と同一の Supabase プロジェクトを再利用**（hinogakuforms がまさに
   そのような作り方をしているのと同じ: `ekthiamerkjgnqxdzlih.supabase.co`・同一 Google OAuth client）。
   新規プロジェクトは作らない。**VMS 用 tenant を追加**し、役員を `tenant_users` 会員にする。
2. **catalog メンテ画面はログイン方式の実装時に一緒に作成**（単独では作らない）。
3. **role 分担（入り口と機能のセット）**:
   - **役員**（slack2mail 基盤・VMS tenant membership で認可）: 準備作業・参加者登録（ENROLL）・
     catalog メンテ・MAPPER（列割当）など**名簿の管理操作**。ランディングから各機能へ。
   - **スキャン担当**（hinotike を改造・**hinotike 既存の認証認可をそのまま使用**）: QR スキャンのみ。
     → hinotike は**別 Supabase プロジェクト**（`gfcqidgvrtxxosthulna.supabase.co`）なので、
     HUB は **2つの issuer（JWKS）を検証する**構成になる（§実装要素 2 参照）。
4. catalog 編集は画面から行えるが、**新規名簿シートの作成は仍Google 側手作業＋SA 共有**
   （Sheets API の制約・runbook §10-16 同手順）。画面は「行の追加・status 変更」まで。

## 確認済みの事実（2026-12-25 実測）

- slack2mail `.env` と hinogakuforms `.env.development` の SUPABASE_URL が**同一プロジェクト**
  （`ekthiamerkjgnqxdzlih.supabase.co`）。hinogakuforms nuxt.config.ts 冒頭にも
  「slack2mail と同一プロジェクト・同一 Google OAuth client」と明記済み。
- 認可モデル: `tenants`（slug 制約: 3-63字・小文字英数ハイフン）+ `tenant_users` + RLS（JWT 依存）。
  hinogakuforms は `requireTenantMembership(event, slug)` で API を保護（server/utils/auth.ts）。
- hinotike は別プロジェクト `gfcqidgvrtxxosthulna`（.env 実測）。

## 現状（HUB_TOKEN 方式）とその問題

- 現状: MAPPER/ENROLL ページは公開静的ページ。API は `Authorization: Bearer <HUB_TOKEN>`（共有秘密）。
  トークンは localStorage に保存され 1 端末 1 回入力で済むが、以下弱点あり:
  - 個人識別・監査ログなし（誰がいつに何したか残らない）
  - 失効・剥奪が手作業（メンバー交代に弱い）
  - 受付スタッフ増員ごとのトークン配布コスト
- **作成意図（参考）**: M1-M2 時点の「心臓部最小構成」方針。RUNNER（マシン間）が Bearer トークン
  を必要とすることから、人用ページも同じ仕組みに統一した。少数の信頼 Operators 想定。

## 採用方針（確定・ユーザー指示）

**slack2mail / hinogakuforms と同一の Supabase プロジェクトを再利用**（新規基盤は作らない）。

参考（hinogakuforms の実装・確認済み）:
- `/login` → Google OAuth → Supabase が `?code=` で `/auth-callback` へ
- `exchangeCodeForSession` でセッション cookie 確立 → `/select-tenant` へ
- API は `requireTenantMembership` / `userSupabaseClient` で保護
- HUB は素の Workers のため、ページは supabase-js（CDN）+ `detectSessionInUrl` で
  同様の Google OAuth をブラウザ内で完結させる（Worker に callback ルートは不要）。

## 目標フロー（ユーザーユースケース）

```
【役員】ログイン（Google via Supabase・slack2mail 基盤・VMS tenant）
  → ランディング（operation 選択）                          ← 新設
      → /catalog  catalog メンテ（イベント追加・status）     ← 新設（ログイン実装時）
      → /enroll   当日登録・参加者登録
      → /mapper   列割当
【スキャン担当】hinotike でログイン（hinotike 既存の認証をそのまま使用）
  → スキャン画面 → HUB checkin（M5 統合時・hinotike 側 JWT を HUB が検証）
```

- 「LD」= 登录后のランディング（トップ）画面であることが確認済み（2026-12-24）。
- イベント選択（catalog）は各ページに既にあり、ランディングとは別レイヤーで残す。

## 実装時に必要な要素（未着手）

1. **Supabase 側準備**: slack2mail プロジェクトに **VMS tenant を追加**（slug 例: `hinogakuvms`）
   し、役員を `tenant_users` に登録。RLS 方針も同 tenant で設定。
2. **Worker 側 JWT 検証（2 issuer）**: `iss` claims で JWKS を選び検証する経路を追加:
   - 役員 API（catalog/mapping/rows 等）: `iss=ekthiamerkjgnqxdzlih` ＋ VMS tenant membership
   - checkin（M5）: `iss=gfcqidgvrtxxosthulna`（hinotike）＋ スキャン許可（hinotike 側の
     認可をそのまま信頼するか、HUB 側で allowlist を持つかは M5 で決定）
   **HUB_TOKEN はマシン用（RUNNER）として存続**。移行期間中の fallback は論点2。
3. **ページ側**: supabase-js 埋め込み（CDN）＋ Google OAuth（同一 client）＋ セッションは
   localStorage 復元で再ログイン不要。hinotike の GoogleLoginButton パターンが参考。
4. **role 判定**: 役員 = VMS tenant の `tenant_users` 会員（hinogakuforms と同じ考え方）。
   機能別（MAPPER のみなど）の細分化が必要なら role 列の追加を検討。
5. **ランディング `/`**: 新規静的ページ（operation リンク＋稼働状況＋ログイン状態表示）。
6. **catalog 保護＋メンテ画面**: `/api/ledger/catalog` の GET/POST（upsert）を
   ログイン JWT＋tenant membership で保護。`/catalog` 画面はログイン実装時に同時作成（確定）。
   書込後は 5 分 cache の即時無効化が必要。
7. **一時 admin API（/api/admin/rows）の扱い**: ログイン導入時に tenant membership 配下へ
   移すか除去か。

## 据え置き（変更しない）

- **RUNNER**: HUB_TOKEN のまま（マシン間認証が正解・人間 login との住み分け）
- **SCAN（M5）**: hinotike は改造して接続、**認証認可は hinotike のものをそのまま使用**
  （2026-12-25 確定）。HUB 側は hinotike project の JWT 検証を追加（m5-hinotike-integration.md
  §5-Q5 の更新参照）。

## 次のアクション

実装指示があったら: Supabase 側準備（VMS tenant・役員登録）→ Worker の 2 issuer 検証追加 →
ランディング＋/catalog 新設 → 既存ページ改修 → M5 接続 の順。