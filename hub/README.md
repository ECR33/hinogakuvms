# hinogaku-hub（HUB）

受付システム「心臓部」の Cloudflare Workers 実装。設計は `docs/proposal-core-system.md`（v3）準拠。

**デプロイ済み**:
- **https://vms.hinogakuenpta.org**（カスタムドメイン・2026-12-25 決定。DNS は Cloudflare が自動作成。Supabase Redirect URLs の登録先はここ）
- https://hinogaku-hub.hinogakupta.workers.dev（workers.dev・RUNNER 含む既存クライアント向けに併存）

LEDGER は catalog 帳簿（`1_0Iuk-...`）経由で各イベントの名簿シートを解決する方式（2026-12-24 方針変更）。
現在 tfd2026 → フラットシート `1lqb65Z5-...`（受付管理簿）を指し、実データ疎通確認済み。

## M1 でできたもの

| 項目 | 内容 |
|---|---|
| Workers エントリ | `/api/health`・`/api/ledger/headers`・`/api/event/:eventId/*`（DO 仲介） |
| LEDGER クライアント | サービスアカウント JWT(RS256) → OAuth2 → Sheets API 読み取り。トークン缓存（isolate メモリ） |
| ヘッダー検出 | 全シートの先頭行を返す（MAPPER の設定割当用データ。M2 で管理画面に接続） |
| EventRoom DO | 冪等キャッシュ・印刷キュー（メモリのみ）・SSE ストリーム（ハートビート確認済） |
| 認証 | `Authorization: Bearer <HUB_TOKEN>`（未設定時は全拒否） |

## M2 でできたもの（2026-12-24）

| 項目 | 内容 |
|---|---|
| MAPPER 管理画面 | `/mapper`（Workers 内で配信する静的ページ）。catalog からイベント選択 → 名簿ヘッダー表示 → 列割当（データシート・番号列・キー列・表示列・印刷列）→ 保存 |
| mapping API | `GET /api/mapping?event=`（名簿の「設定」タブ読取）/ `POST /api/mapping?event=`（同タブへ書込・自動で「設定」タブ作成） |
| 保存形式 | 名簿内「設定」タブ：`key | value` 行（sheet_name / number_column / key_column / display_columns / print_columns）。複数列は `,` 区切り |
| 検証 | 書込→読戻しラウンドトリップ実データ確認済み。tfd2026 の割当: 番号列=受付番号、表示=参加者名/よみがな/カテゴリ、印刷=よみがな/カテゴリ |

注: HUB のデプロイ直後数秒は旧バージョンの isolate が混在し得るため、新ルートが `not found` を返す窓がある（rollout 競合・再試行で解消）。

## M3 でできたもの（受付 webhook・2026-12-24）

| 項目 | 内容 |
|---|---|
| `POST /api/event/:eventId/checkin` | 番号照合（mapping の number_column）→ DO `/claim` で冪等判定 → 受付ログ追記 → 印刷キュー投入 |
| 応答 | `recorded`（初回・券面 fields 付き）/ `done`（記録済み）/ `unknown`（該当なし・ヒアリング案内） |
| `GET /api/event/:eventId/search?q=` | 表示列部分一致検索（最大20件）。氏名照合の救済用 |
| 受付ログ | 名簿に「受付ログ」タブを自動作成（**受付番号・日時・窓口・結果 のみ・氏名なし**） |
| DO `/claim` | 外部からは 404（番号の先取り防止）。内部（checkin 処理）のみ使用 |
| 検証 | 本番 HUB に対して実測: recorded / 重複 done / 未知番号 unknown / 検索 / claim 遮断すべて確認・テスト行は削除済み |

## M4 でできたもの（RUNNER・2026-12-24）

`../runner/` に印刷側プログラム（Node・依存ゼロ）。詳細は `../runner/README.md`。

- SSE 主経路＋`/queue` ポーリング（5秒）のフォールバック、直列印刷キュー、job ID で重複排除
- 印刷完了/失敗を `/status` に報告、管理画面（`http://localhost:8787/`）で状況確認・テスト印刷・リプリント
- 印刷バックエンドは `PRINT_BACKEND=mock`（差し替え可能・brother stub 準備済み）
- 検証: 本番 HUB に対して checkin → RUNNER 印刷 → `/job` が `printed` になるまで実測

## M6 でできたもの（ENROLL 当日登録・2026-12-24）

| 項目 | 内容 |
|---|---|
| `POST /api/event/:eventId/enroll` | 受付番号**自動採番**（既存末尾数字の最大値+1・3 ゼルメ埋め）→ 名簿に行追加 → 印刷キュー投入 → 受付ログ追記（結果=「当日登録」） |
| `/enroll` 管理ページ | 公開静的ページ。トークン→イベント選択→名簿ヘッダーから動的フォーム生成（番号列は自動採番と表示）→窓口入力→登録 |
| 検証 | 本番 HUB 実測: 採番 001・行追加・RUNNER 印刷（printed）・ログ追記・クリーンアップまで確認 |
| 注意 | 採番は「読み取り→+1」なので**同時 enroll が同一番号を拾う窓**あり（当日登録は低頻度想定・要るなら DO 直列化）。事前申込の番号範囲外であること |

## M7 リハーサル結果（2026-12-24・50スキャン実測）

| 指標 | 値 |
|---|---|
| 成否 | 50/50 recorded・エラー 0・冪等 5/5（再スキャン=done） |
| 応答時間 | avg 901ms / p50 856ms / **p95 1223ms** / max 2119ms |
| 判定 | **GO**（目標 2–4s のうち ≤2s 側） |
| 発見と対策 | ① Sheets **read quota 60/min** を burst で超過 → mapping(5分)・受付ログ存在(10分) の isolate 缓存で read を **4→1-2/チェックイン** に削減（writeMapping で無効化）② 未処理例外が HTML 500 を返していた → 最上位 catch で JSON+`retry` フラグ化 ③ 行 단위削除（deleteByPrefix）は subrequest 上限(50)にヒット → `clearRange` op（1 リクエスト）を追加 |

注: リハーサルはソフトウェア模擬（1.5s間隔）。**実機（スマホ+プリンタ）での本番前リハーサルは未実施**。
実運用想定（3窓口・計100名/20分 ≒ 5scan/min）では quota 余裕は大きい。

## 一時 admin エンドポイント（検証・運用清理用）

`POST /api/admin/rows?event=<code>`（HUB_TOKEN ゲート）: `append` / `read` / `deleteByPrefix` / `clearRange`。
M3 テストの seed/cleanup とリハーサル清理に使用。**イベント本番運用では除去または token 共有 minimized を推奨**（コード内コメントにも明記）。

## 実装メモ（ハマりどころ・追記）

- **Google Sheets read quota = 60/分/ユーザー**（429 RESOURCE_EXHAUSTED）。チェックインごとに full-sheet read が発生するため、burst 時超过する。缓存（mapping 5分・ログ存在 10分・catalog 5分）で緩和済み。
- **SA 鍵は 2 本とも有効**（2026-12-24 実測確認）: ① Worker secret の GOOGLE_PRIVATE_KEY（指紋 5f4a1a29…・本番 HUB が使用中）② `secrets/service-account.json`（指紋 9765f332…・ユーザー保管・2026-12-24 に token 発行 200 + catalog/名簿読取 200 を確認）。以前 disk 鍵が `invalid_grant` になった事象は再現せず、**現在はこの 2 本どちらも同一个 SA（slack2mail@…）として動作**。ローカル脚本は secrets/service-account.json を直接使用可（node:crypto で JWT 署名・WebCrypto importKey は使用しない）。
- `deleteDimension`（batchUpdate）はドキュメント通りの形式でも 400 を返す事象あり → `deleteRowsByPrefix` は `clearValues` フォールバック（セルを空にする・行は残るが trailing 空行は読取で省略され append が reuse する）。

## 実装メモ（ハマりどころ）

- **workerd の WebCrypto `importKey("spki")` がこのサービスアカウント鍵を拒否する**（"Invalid SPKI input."）。
  DER・magic・長さはすべて正しく、鍵自体も node:crypto で署名可能 → **nodejs_compat の `node:crypto` で JWT 署名する方式に修正済み**（`src/sheets.ts`）。WebCrypto 実装に戻さないこと。
- `nodeCrypto.sign()` には文字列でなく `Buffer.from(...)` を渡す必要あり。

## サービスアカウントの共有について

- 鍵は hinogakuforms と同一の SA（`slack2mail@hinogakuenpta.iam.gserviceaccount.com`、プロジェクト `hinogakuenpta`）を流用。
- **イベント帳簿は hinogakuforms の運用（手動作成 → SA が所属する Google グループに編集者共有）により、既に SA に編集権限がある** → 追加共有作業は不要（実データで読み取り確認済み）。
- 将来 **新規** の Spreadsheet を LEDGER にする場合は、hinogakuforms runbook §10-16 と同じ「手動作成 → SA グループに編集者共有」を行う。

## セットアップ（登録済みの内容・再登録する場合）

```
npx wrangler secret put HUB_TOKEN              # 値は ../secrets/hub-token.txt
npx wrangler secret put GOOGLE_CLIENT_EMAIL    # slack2mail@hinogakuenpta.iam.gserviceaccount.com
npx wrangler secret put GOOGLE_PRIVATE_KEY     # どちらの鍵でも有効（2026-12-24 実測）。現行 secret は 5f4a1a29…、secrets/service-account.json は 9765f332…
```

### LEDGER の指し先（2026-12-23 方針変更）

旧的イベント帳簿（tfd2026）は**不使用**（`SPREADSHEET_ID` secret は削除済み）。
今後は **フラットシート**（印刷データ＋連絡先を1行1人で記入・slack2mail と hinogakuvms で共用）を LEDGER とする。
指し先の定義は次の2通り:

- **カタログ方式（推奨・複数イベント対応）**: catalog シート（列: `event_code | spreadsheet_id | title | status`）を
  手動作成 → SA グループに編集者共有 → `npx wrangler secret put CATALOG_SPREADSHEET_ID`
  → HUB は `/api/ledger/catalog` と `/api/ledger/headers?event=<code>` で解決（5分缓存）
- **直指定方式（単一イベント）**: フラットシートの ID を `npx wrangler secret put SPREADSHEET_ID`

いずれもフラットシート自体は **SA では自動作成できない**（存储服务なし）ため、手動作成＋SA グループへの編集者共有が必要
（hinogakuforms runbook §10-16 と同手順）。

## ローカル開発

```
npm run dev        # wrangler dev（.dev.vars の HUB_TOKEN が有効）
npm run typecheck  # tsc --noEmit
```

確認済み（M1・ローカル）:

```
GET  /api/health                          → {"ok":true,"ledgerConfigured":false}
GET  /api/ledger/headers (トークンなし)    → 401
GET  /api/ledger/headers (SA 未設定)      → 503（LEDGER 未設定を明示）
GET  /api/event/demo1/queue              → {"jobs":[]}
POST /api/event/demo1/enqueue            → 印刷キューに追加・SSE 配信経路あり
GET  /api/event/demo1/stream             → SSE 接続確立（": hello" 受信）
```

## 設計上の注意（v3 準拠）

- **PII は DO メモリのみ**（印刷キュー）。D1/KV に恒久保存しない。イベント終了で破棄
- 受付ログ（LEDGER への追記）は M3 で追加。氏名は書かない（番号・日時・窓口・結果のみ）
- DO のメモリキューは再起動で消え得る。冪等性の「正」は LEDGER、回復はリプリント（runbook 準拠）

## 認証刷新（2026-12-25・役員ログイン方式）

`docs/auth-login-design.md` 準拠で **slack2mail と同一の Supabase プロジェクト**（`ekthiamerkjgnqxdzlih`）
を役員認証に再利用する仕組みを追加。データスコープは **`hinogaku` tenant 固定**（簡易設計）。

| 項目 | 内容 |
|---|---|
| ランディング `/` | 新規。Google ログイン（supabase-js CDN・同一 OAuth client）→ `hinogaku` 会員なら catalog/mapper/enroll へのリンク。非会員は所属 tenant を表示して案内 |
| catalog メンテ `/catalog` | 新規。役員ログイン必須で catalog 行の一覧・追加・更新（`POST /api/ledger/catalog` upsert・書込時は cache 即時無効化・監査ログに email 出力） |
| `GET /api/whoami` | 認証状況（トークン `{via:"token"}` / 役員 JWT `{via:"jwt", email, tenant}`） |
| 管理系 API ゲート | `HUB_TOKEN`（移行期間 fallback・マシン用）**または** 役員 JWT（`src/auth.ts`: JWKS 署名検証＋membership はユーザー自身のトークン+RLS で照合・service role 不使用） |
| イベント系 API | `/api/event/*` は HUB_TOKEN（RUNNER 用）。**M5（2026-12-26）: `checkin`/`search` は hinotike スキャン担当 JWT も受理**（hinotike Supabase の JWKS 検証＋`is_registered_user()` RPC・本人トークン+RLS）。印刷キュー等の DO 中継 route はトークンのまま。**例外的に `enroll` は役員操作 → 役員 JWT も受理**（2026-12-25）。hinotike（ブラウザ）直結のため `/api/event/*` は CORS 対応（preflight・許可 Origin は `SCAN_CORS_ORIGINS`） |
| MAPPER/ENROLL ページ | **役員ログイン対応**（2026-12-25）: ログイン済み（hinogaku 会員）なら **HUB_TOKEN 入力は不要**（JWT を API に付与・トークン欄は非表示）。未ログイン時は従来のトークン入力のまま（fallback） |
| vars | `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`（役員認証）＋ M5 追加: `HINOTIKE_SUPABASE_URL` / `HINOTIKE_SUPABASE_PUBLISHABLE_KEY` / `SCAN_CORS_ORIGINS`（wrangler.toml・**公開前提の値のみ**。service role 键は置かない） |
| 検証 | API 側は実測済み（whoami 3 系統・catalog insert/update/検証/cleanup・fake JWT 401・enroll のトークン/無認証 401）。ページは描画＋注入確認済み。**役員の実ログイン確認は未実施**（下記前提あり） |

### ⚠ ログイン成立の前提（未確認・要ユーザー操作）

1. **Supabase の Redirect URLs 登録**: Dashboard → Authentication → URL Configuration に
   **`https://vms.hinogakuenpta.org/*`**（ワイルドカード1本で `/` と `/catalog` をカバー・推奨）を
   追加する。ページは **current URL をそのまま `redirectTo` として要求する**（supabase-js の
   ブラウザ内完結方式・`detectSessionInUrl` が `?code=` を自動処理）ため、
   **`…/api/auth-callback` のような別ルートは不要**（Nuxt 方式の hinogakuforms/slack2mail と異なる）。
   不一致のままだと Supabase が **Site URL（slack2mail）へフォールバック**し、
   ログインしても slack2mail に飛ばされる（2026-12-25 に実発生・修正手順はここ）。
   workers.dev URL も使うなら `https://hinogaku-hub.hinogakupta.workers.dev/*` も追加。
2. **役員の membership**: テストに使う Google アカウントが `hinogaku` tenant の
   `tenant_users` 会員であること（非会員なら 403「会員ではありません」が正しく出ます）。

## マイルストーン状況（2026-12-25 時点）

- ✅ **M1**: Workers エントリ・LEDGER クライアント・DO・認証
- ✅ **M2**: MAPPER 管理画面・mapping API
- ✅ **M3**: 受付 webhook（checkin/search・冪等・受付ログ）— 本番実測済み
- ✅ **M4**: RUNNER（SSE+ポーリング・直列印刷・mock バックエンド）— 本番実測済み
- ✅ **M6**: ENROLL 当日登録（自動採番・行追加・印刷キック）— 本番実測済み
- ✅ **M7**: リハーサル（50 scan・p95 1.2s・GO 判定）— ソフト模擬。実機リハーサルは**未実施**
- ✅ **認証刷新（役員）**: ランディング・/catalog・JWT 検証・whoami — API 実測済み。**実ログイン確認は前提2点（Redirect URLs・membership）後**
- 🔶 **M5**: SCAN（hinotike）統合 — 調査完了、`docs/m5-hinotike-integration.md` に計画。**QR 形式・窓口の決め方などの仕様決定待ちで実装保留**

## 残タスク（ユーザー確認後に）

1. **Supabase Redirect URLs 登録＋役員 membership 確認 → 実ログイン確認**（上記 ⚠ 参照）
2. M5 仕様決定（QR 中身・窓口）→ hinotike 側実装（認証は hinotike 既存をそのまま使用・確定済み）
3. 実機リハーサル（スマホ 3 台 + プリンタ + 本番データ 100 名）
4. ~~disk SA 鍵の差し替え~~ **完了**（2026-12-24: secrets/service-account.json を確認・動作実測済み）
5. 印刷バックエンド実機化（brother 等・runner/src/printers/ 差し替え点あり）
5. 本番運用判断: 一時 admin エンドポイント（/api/admin/rows）の除去 or 保護強化