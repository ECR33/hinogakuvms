# 認証設計メモ — 役員ログイン方式への移行（hinogakuforms 同方式）

状態: **議論のみ・未実装**（2026-12-24 方針確定「hinogakuforms と同じ認証方式」→ 2026-12-25 role 分担確定）

## 確定した方向（2026-12-25 ユーザー確認）

1. **catalog メンテ画面はログイン方式の実装時に一緒に作成**（単独では作らない）。
2. **role 分担（入り口と機能のセット）**:
   - **役員**（hinogakuforms と同じ認証認可）: 準備作業・参加者登録（ENROLL）・
     catalog メンテ・MAPPER（列割当）など**名簿の管理操作**。ランディングから各機能へ。
   - **スキャン担当**（役員とは別の認可された人・**hinotike の認証認可**）: QR スキャン（受付）のみ。
     → hinotike は Supabase + Google OAuth なので、**基盤は共通・membership/role で分離**できる。
3. catalog 編集は画面から行えるが、**新規名簿シートの作成は仍Google 側手作業＋SA 共有**
   （Sheets API の制約・runbook §10-16 同手順）。画面は「行の追加・status 変更」まで。

## 現状（HUB_TOKEN 方式）と its 問題

- 現状: MAPPER/ENROLL ページは公開静的ページ。API は `Authorization: Bearer <HUB_TOKEN>`（共有秘密）。
  トークンは localStorage に保存され 1 端末 1 回入力で済むが、以下弱点あり:
  - 個人識別・監査ログなし（誰が何时に何したか残らない）
  - 失効・剥奪が手作業（メンバー交代に弱い）
  - 受付スタッフ増員ごとのトークン配布コスト
- **作成意図（参考）**: M1-M2 時点の「心臓部最小構成」方針。RUNNER（マシン間）が Bearer トークン
  を必要とすることから、人用ページも同じ認証に統一した。少数の信頼 Operators 想定。

## 採用方針（確定・ユーザー指示）

**hinogakuforms と同一: Supabase Auth + Google OAuth**。

hinogakuforms の実装（参考・確認済み）:
- `/login` → Google OAuth → Supabase が `?code=` で `/auth-callback` へ
- `exchangeCodeForSession` でセッション cookie 確立 → `/select-tenant` へ
- API は `requireTenantMembership` / `userSupabaseClient` で保護

## 目標フロー（ユーザーユースケース）

```
【役員】ログイン（Google via Supabase・hinogakuforms 同方式）
  → ランディング（operation 選択）                          ← 新設
      → /catalog  catalog メンテ（イベント追加・status）     ← 新設（ログイン実装時）
      → /enroll   当日登録・参加者登録
      → /mapper   列割当
【スキャン担当】hinotike でログイン（Supabase・役員とは別 membership）
  → スキャン画面 → HUB checkin（M5 統合時）
```

- 「LD」= 登录后のランディング（トップ）画面であることが確認済み（2026-12-24）。
- イベント選択（catalog）は各ページに既にあり、ランディングとは別レイヤーで残す。

## 実装時に必要な要素（未着手）

1. **Supabase 側準備（論点1）**: hinogakuforms プロジェクト再利用（**役員 membership** 追加）
   vs 新規プロジェクト。Hinotike スキャン担当も同じ基盤の別 membership として分離できれば、
   「共通基盤・role で分離」が実現できる（2026-12-25 方針）。reuse なら tenant モデルも活用可。
2. **Worker 側 JWT 検証**: Supabase JWKS（公開鍵）で Bearer token を検証する経路を追加（~30-50 行）。
   **HUB_TOKEN はマシン用（RUNNER）として存続**。ページはログイン JWT で保護。
   スキャン担当の checkin 呼び出しも JWT 検証に揃えるか要確認（M5  integration 時・論点）。
   移行期間中はトークンも fallback として許容か（論点2）。
3. **ページ側**: supabase-js 埋め込み（CDN）＋ GoogleLoginButton（hinotike の
   `app/components/GoogleLoginButton.vue` パターン流用）＋ auth callback 処理。
   セッションは localStorage 復元で再ログイン不要に。
4. **role 判定（論点3）**: 役員（管理操作）vs スキャン担当（checkin のみ）の分担。
   Supabase membership/tenant or role column のどちらで持つか（2026-12-25 に分担は確定・仕組みは未決定）。
5. **ランディング `/`**: 新規静的ページ（operation リンク＋稼働状況＋ログイン状態表示）。
6. **catalog 保護＋メンテ画面（論点4）**: `/api/ledger/catalog` の GET/POST（upsert）を
   ログイン JWT＋役員 role で保護。`/catalog` 画面はログイン実装時に同時作成（2026-12-25 確定）。
   書込後は 5 分 cache の即時無効化が必要。
7. **一時 admin API（/api/admin/rows）の扱い**: ログイン導入時に役員 role 配下へ移すか除去か。

## 据え置き（変更しない）

- **RUNNER**: HUB_TOKEN のまま（マシン間認証が正解・人間 login との住み分け）
- **SCAN（M5）**: スキャン担当は **hinotike の認証認可（Supabase + Google OAuth）** で対応
   することが 2026-12-25 に確定。HUB への持ち物（セッション JWT）もこの方向で
   M5 統合時に接続する（m5-hinotike-integration.md §5-Q5 の更新参照）。

## 次のアクション

実装指示があったら: 論点1・3・4 の決定（Supabase 構成・role の仕組み・catalog 書込）→
Worker 検証追加 → ランディング＋/catalog 新設 → 既存ページ改修 の順。