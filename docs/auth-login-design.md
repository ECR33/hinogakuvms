# 認証设计メモ — MAPPER/ENROLL をログイン方式へ（ hinogakuforms 同方式 ）

状態: **議論のみ・未実装**（2026-12-24 ユーザー確認: 「hinogakuforms と同じ認証方式を採用したい」）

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
ログイン（Google via Supabase）
  → ランディング（operation 選択: ENROLL / MAPPER / 稼働状況）   ← 新設
      → /enroll   当日登録（ログイン全員）
      → /mapper   列割当（管理者のみ・role 制限）
```

- 「LD」= 登录后のランディング（トップ）画面であることが確認済み（2026-12-24）。
- イベント選択（catalog）は各ページに既にあり、ランディングとは別レイヤーで残す。

## 実装時に必要な要素（未着手）

1. **Supabase 側準備（論点1）**: hinogakuforms プロジェクト再利用（operators を membership 追加）
   vs 新規プロジェクト。reuse なら tenant モデル（VMS 用 tenant）も活用法あり。
2. **Worker 側 JWT 検証**: Supabase JWKS（公開鍵）で Bearer token を検証する経路を追加（~30-50 行）。
   **HUB_TOKEN はマシン用（RUNNER・将来 SCAN）として存続**し、ページはログイン JWT で保護。
   移行期間中はトークンも fallback として許容か（論点2）。
3. **ページ側**: supabase-js 埋め込み（CDN）＋ GoogleLoginButton（hinotike の
   `app/components/GoogleLoginButton.vue` パターン流用）＋ auth callback 処理。
   セッションは localStorage 復元で再ログイン不要に。
4. **role 判定（論点3）**: email 許可リスト（Worker secret）vs Supabase role/tenant membership。
   MAPPER=管理者のみ / ENROLL=全員、の分担を実現。
5. **ランディング `/`**: 新規静的ページ（操作リンク＋稼働状況＋ログイン状態表示）。
6. **catalog API の保護（論点4）**: `/api/ledger/catalog` 等は現状トークン必須。
   ランディングでイベント一覧を出すならログイン JWT でも読めるよう拡張。

## 据え置き（変更しない）

- **RUNNER**: HUB_TOKEN のまま（マシン間認証が正解・人間 login との住み分け）
- **SCAN（M5）**: 仕様決定待ち。hinotike 側は Google login 済みのため、
  HUB への持ち物（JWT vs トークン）は M5 統合時に併せて決める（m5-hinotike-integration.md §5-Q5）。

## 次のアクション

実装指示があったら: 論点1-4 の決定 → Worker 検証追加 → ページ改修 → ランディング新設 の順。