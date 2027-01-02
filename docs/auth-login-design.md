# 認証設計メモ — 役員ログイン方式への移行（slack2mail 基盤の再利用）

状態: **役員側は実装・デプロイ済み**（2026-12-25・Version c175a0b0。API 側実測済み、
実ログイン確認は「Supabase Redirect URLs 登録＋役員 membership」の前提後・hub/README.md 参照）。
**公開 URL は `https://vms.hinogakuenpta.org` に決定**（2026-12-25・Cloudflare カスタムドメイン・
DNS 自動作成済み。workers.dev URL は RUNNER 向けに併存）。M5（スキャン担当 JWT 接続）は
**HUB 側検証を 2026-12-26 に実装・本番デプロイ済み**（checkScanner・m5-hinotike-integration.md §7）。

## 確定した方向（2026-12-25 ユーザー確認）

1. **認証基盤は slack2mail と同一の Supabase プロジェクトを再利用**（hinogakuforms がまさに
   そのような作り方をしているのと同じ: `ekthiamerkjgnqxdzlih.supabase.co`・同一 Google OAuth client）。
   新規プロジェクトも新規 tenant も作らない。**slack2mail 既存の `hinogaku` tenant を利用**し、
   役員はその tenant の `tenant_users` 会員であることで認可する。
2. **ログイン UX は slack2mail と同じ**: Google ログイン → 所属 tenant の一覧を表示して選択
   （所属が1件なら自動でそのテナントへ遷移・select-tenant.vue の watchEffect 実装を参考）。
   VMS のデータは **tenant=`hinogaku` 固定**（簡易設計・後述）なので、実質のゲートは
   「hinogaku tenant の会員であるか」。複数 tenant 所属の人は選択画面で hinogaku を選ぶ。
3. **catalog メンテ画面はログイン方式の実装時に一緒に作成**（単独では作らない）。
4. **role 分担（入り口と機能のセット）**:
   - **役員**（slack2mail 基盤・`hinogaku` tenant membership で認可）: 準備作業・参加者登録（ENROLL）・
     catalog メンテ・MAPPER（列割当）など**名簿の管理操作**。ランディングから各機能へ。
   - **スキャン担当**（hinotike を改造・**hinotike 既存の認証認可をそのまま使用**）: QR スキャンのみ。
     → hinotike は**別 Supabase プロジェクト**（`gfcqidgvrtxxosthulna.supabase.co`）なので、
     HUB は **2つの issuer（JWKS）を検証する**構成になる（§実装要素 2 参照）。
5. catalog 編集は画面から行えるが、**新規名簿シートの作成は仍Google 側手作業＋SA 共有**
   （Sheets API の制約・runbook §10-16 同手順）。画面は「行の追加・status 変更」まで。

## tenant 固定 vs 多 tenant（2026-12-25 評価）

- **決定（ユーザー指示）**: データスコープは **`hinogaku` tenant 固定**の簡易設計で開始。
- **多 tenant への拡張性は「auth 層は容易・data 層は要schema」**:
  - auth 層: membership 照合は元々 tenant 単位（slug 指定クエリ）。slug を定数
    （`VMS_TENANT_SLUG = 'hinogaku'`）に集約しておけば、差し替え/引数化は容易。
  - data 層: catalog（`event_code|spreadsheet_id|title|status`）に **tenant 次元がない**。
    真の多 tenant は「catalog に tenant 列追加＋endpoint でのスコープ絞り込み」が必要で、
    名簿シート・MAPPER/ENROLL/catalog 画面のすべてに波及。**今やるのは非推奨**。
  - 結論: 実装は slug 定数集約＋tenant 引数の受け取り口だけ用意し、拡張は将来に回す。

## 確認済みの事実（2026-12-25 実測）

- slack2mail `.env` と hinogakuforms `.env.development` の SUPABASE_URL が**同一プロジェクト**
  （`ekthiamerkjgnqxdzlih.supabase.co`）。hinogakuforms nuxt.config.ts 冒頭にも
  「slack2mail と同一プロジェクト・同一 Google OAuth client」と明記済み。
- 認可モデル: `tenants`（slug 制約: 3-63字・小文字英数ハイフン）+ `tenant_users` + RLS（JWT 依存）。
  hinogakuforms は `requireTenantMembership(event, slug)` で API を保護（server/utils/auth.ts）。
- hinotike は別プロジェクト `gfcqidgvrtxxosthulna`（.env 実測）。
- **slack2mail の tenant 選択 UX（2026-12-25 実測・VMS も同じ做法にする対象）**:
  - `app/pages/select-tenant.vue`: 所属一覧を表示。**所属が1件なら自動でそのテナントへ遷移**
    （`watchEffect` で `length === 1` → `navigateTo('/'+slug)`）。
  - `app/middleware/auth.global.ts`: パスに tenant slug が無ければ `/select-tenant` へ、
    あれば `tenant_users`＋`tenants!inner` で membership を照合して tenant 情報を引き継ぐ。
  - RLS: `tenant_users_self_select`（本人の所属行のみ SELECT 可）＋ `is_member_of_tenant` 系ポリシー。
    → VMS のページでも「自分の所属 tenant 一覧」は RLS 経由で安全に読める。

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
【役員】ログイン（Google via Supabase・slack2mail 基盤・hinogaku tenant）
  → （所属 tenant 一覧 → 選択。1件なら自動遷移・slack2mail と同じ UX）
  → ランディング（operation 選択）                          ← 新設
      → /catalog  catalog メンテ（イベント追加・status）     ← 新設（ログイン実装時）
      → /enroll   当日登録・参加者登録
      → /mapper   列割当
【スキャン担当】hinotike でログイン（hinotike 既存の認証をそのまま使用）
  → スキャン画面 → HUB checkin（M5 統合時・hinotike 側 JWT を HUB が検証）
```

- 「LD」= ログイン後のランディング（トップ）画面であることが確認済み（2026-12-24）。
- イベント選択（catalog）は各ページに既にあり、ランディングとは別レイヤーで残す。
- VMS のデータスコープは `hinogaku` 固定のため、tenant 選択あても
  「hinogaku 会員であるかの確認」として機能する（非会員は unauthorized 扱い）。

## 実装時に必要な要素（未着手）

1. **Supabase 側準備**: **新規作成は不要**。slack2mail 既存の `hinogaku` tenant に
   役員を `tenant_users` 登録するだけ（RLS は既存ポリシーがそのまま効く）。
2. **Worker 側 JWT 検証（2 issuer）**: `iss` claims で JWKS を選び検証する経路を追加:
   - 役員 API（catalog/mapping/rows 等）: `iss=ekthiamerkjgnqxdzlih` ＋ `hinogaku` tenant membership
     （slug は `VMS_TENANT_SLUG` 定数。将来の多 tenant 化に備えて引数化の口だけ用意）
   - checkin（M5）: `iss=gfcqidgvrtxxosthulna`（hinotike）＋ スキャン許可 →
     **2026-12-26 実装済み**: hinotike 側の認可（ログイン+users 登録）をそのまま信頼する方式
     （`is_registered_user()` RPC を本人トークン+RLS で呼ぶ。HUB 側に allowlist は持たない）。
     search も同経路。印刷キュー等の DO 中継 route はトークンのまま。
   **HUB_TOKEN はマシン用（RUNNER）として存続**。移行期間中の fallback は論点2。
3. **ページ側**: supabase-js 埋め込み（CDN）＋ Google OAuth（同一 client）＋ セッションは
   localStorage 復元で再ログイン不要。hinotike の GoogleLoginButton パターンが参考。
4. **role 判定**: 役員 = `hinogaku` tenant の `tenant_users` 会員（hinogakuforms と同じ考え方）。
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

実装指示があったら: Supabase 側準備（`hinogaku` tenant への役員登録）→ Worker の 2 issuer 検証追加 →
ランディング＋/catalog 新設（tenant 選択 UX 含む）→ 既存ページ改修 → M5 接続 の順。

---

# パスキー（WebAuthn）導入メモ（2027-01-02 追加・実装／Supabase 設定／本番実機確認済み）

## 目的と棲み分け

- **パスキーは「認証手段の追加」であり「認可の変更」ではない。** どちらの経路でも同じ Supabase
  セッション／JWT が発行され、`vms/server/utils/auth.ts` の `requireMember()` と
  `hub/src/auth.ts` の `checkOfficer` / `checkScanner`（ハブ側は本改名前の名称のまま）は無変更。
- **Google OAuth = 身元の錨（identity anchor）兼 復旧経路**。`auth.users` の `sub`/`email` を生む唯一の経路。
- **パスキー = 日常の入口**。discoverable credential なのでメール入力なしでログインできる。
- **Supabase の仕様の制約**: パスキー登録は「既存で・メール確認済み・非匿名のログイン済みユーザー」が必須。
  → 初回は必ず Google → 登録、の 2 歩になる（想定された設計）。

## 変更した箇所（vms のみ）

| ファイル | 内容 |
| --- | --- |
| `vms/app/composables/usePasskey.ts` | 新規。`register()` / `login()` / 対応判定 `isWebAuthnAvailable()` / エラー日本語化 / 「この端末で登録済み」判定 |
| `vms/app/components/AuthButtons.vue` | 新規。パスキー＋Google の導線共通部品（`/` と `/login` で共用） |
| `vms/app/pages/login.vue` | `AuthButtons` を使用。パスキー対応端末では「パスキーでログイン」を主ボタン、Google を復旧経路として常時表示 |
| `vms/app/pages/index.vue` | 独自の Google ボタンを廃止し `AuthButtons` へ（ログアウト後のランディングにパスキー導線を出す）。読込中はスピナー＋`USkeleton` |
| `vms/app/layouts/default.vue` | アカウントドロップダウン／モバイルドロワーに「この端末をパスキー登録」（この端末で登録済みなら非表示） |

**変更していないもの**: `hub/src/*`（`checkOfficer` を含む）・RLS・`requireMember()`・RUNNER の `HUB_TOKEN`・
hinotike（別 Supabase プロジェクト）・ハート部（checkin 冪等・印刷キュー・DO）。

`@supabase/supabase-js` は実測 **2.121.0**。同バージョンでは passkey API はデフォルト有効で、
ドキュメントにある `auth: { experimental: { passkey: true } }` は **deprecated（効かない・書かなくてよい）**。
→ `nuxt.config.ts` の変更は不要だった。

## Supabase プロジェクト側の設定（**共用基盤・要実施**）

slack2mail / hinogakuforms と同一プロジェクトの設定なので **3 アプリ全てに効く**。
有効化しない限りサーバは `passkey_disabled` を返す（アプリはトーストでそれを表示する）。

1. **設定のスナップショットを先に取る**（復元用）:
   ```bash
   export SUPABASE_ACCESS_TOKEN=...   # ダッシュボード > Account > Tokens（このリポジトリには置いていない）
   curl -s https://api.supabase.com/v1/projects/ekthiamerkjgnqxdzlih/config/auth \
     -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" \
     | jq '{passkey_enabled, webauthn_rp_id, webauthn_rp_display_name, webauthn_rp_origins}'
   ```
2. **有効化**（ダッシュボード Authentication → Passkeys、または Management API PATCH）:
   - `webauthn_rp_id` = **`hinogakuenpta.org`**（スキーム・ポート・パスなし）
   - `webauthn_rp_origins` = **`https://vms.hinogakuenpta.org`**（当面は 1 本だけ。追加は最大 10 本）
   - `webauthn_rp_display_name` = `Hinogaku VMS`
3. **可逆性**: `passkey_enabled` の on/off は可逆で、Google OAuth・既存セッション・RLS には無影響。
   Origins / Display Name も上記スナップショットで復元可。
   ただし **RP ID だけ実質不可逆**（変更すると登録済みパスキーが全て使用不能になり再登録が必要）。
   登録開始後は固定にすること。
4. **料金**: 追加課金なし。パスキー認証は既存ユーザーの認証なので MAU も増えない。

## 適用範囲（2027-01-02 確定）

- **対象**: Nuxt（`vms`）の会員ログインのみ。
- **対象外**: hub 内蔵 UI（`enroll-ui`/`mapper-ui`/`designer-ui`/`catalog-ui`・workers.dev オリジン）。
  パスキーは RP ID と origin に暗号的に束縛されるため workers.dev では同じ credential が使えない。
  → ここは Google / `HUB_TOKEN` のまま。
- **受付の共用 PC は Google のままを推奨**（個人パスキーを共用機に登録すると本人しか開けない端末になり
  交代運用が崩れる）。個人スマホがパスキーの主用途。
- hinotike（スキャン担当）へ横展開する場合は別プロジェクト
  （`gfcqidgvrtxxosthulna`）の設定変更が別途必要。

## 「この端末で登録済み」の判定（メニューの出し分け）

WebAuthn には **この端末に credential が存在するかを問い合わせる API が無い**
（`navigator.credentials` に登録済みの鍵を列挙させる手段は仕様上存在しない）。
`auth.passkey.list()` は **アカウント全体の登録一覧**を返すだけで、端末別の情報が取れない。

→ そこで `usePasskey()` で、**登録成功／パスキーログイン成功**を `localStorage` の
`vms:passkey-device:<user_id>` に記録し、それを `registered` として返す。
ドロップダウン／ドロワーの「この端末をパスキー登録」は `supported && !registered` のときだけ出す。

- 副作用は小さい: マークが消えても再登録できるだけ。サーバは二重登録を
  `webauthn_credential_exists` で弾くため安全性は落ちない。
- 逆方向（サーバ側で credential を削除したがマークは残る）は、登録メニューが出なくなる。
  復旧は Google ログイン（`/login` に導線あり）。

## 剥奪・運用

- `tenant_users` から外せば、次の API 呼び出しで `requireMember()` / `checkOfficer()` が弾くので
  **データアクセスは即時に止まる**（パスキーが残っていてもログイン後の画面は空になる）。
- 丁寧にやるなら Dashboard（または Admin API `auth.admin.passkey.deletePasskey`）で credential も削除する 2 操作。
- 登録一覧は Dashboard と `auth.passkey.list()`（friendly_name・last_used_at）で確認できる。
- 多端末登録は想定内（上限超過は `too_many_passkeys`）。同期 Password Manager に依拠せず
  「使う端末ごとに登録」が確実。

## 実施済みの確認と残課題

- Supabase 側: `passkey_enabled = true`、`webauthn_rp_id = hinogakuenpta.org` を有効化済み。
  `POST /auth/v1/passkeys/authentication/options` が HTTP 200 を返すことで実測確認。
- 本番実機: Google ログイン → 「この端末をパスキー登録」 → ログアウト → **パスキーで再ログイン成功**（ユーザー確認済み）。
- 非対応ブラウザで Google のみの表示になること（`supported` は `onMounted` 後判定。SSR HTML には Google ボタンのみ出る）。
- 残: Android / 他ブラウザでの登録－再ログイン確認、および複数人が同じ端末を使うケースの運用確認。
  コード側の型チェックは追加エラーなし（ベースライン 39 件のまま）。
