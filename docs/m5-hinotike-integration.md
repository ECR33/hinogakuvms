# M5 — hinotike（SCAN 側）HUB 統合計画

作成: 2026-12-24 / 状態: **仕様決定済み・実装・本番デプロイ・実地スキャン確認完了（2026-12-26）**
（決定と実装の内容は §7。論点は §5-Q1〜Q4 すべて解消済み。残は印刷 end-to-end と slack2mail 側作業）

## 1. 調査結果（hinotike の現状）

- **構成**: Nuxt アプリ（Cloudflare デプロイ・Supabase 認証）。QR 読み取りは `app/components/QrScanner.vue`（qr-scanner / @zxing/library）。
- **QR の中身**:
  - 登録用: `hinotike-registration:<uuid nonce>`（利用者許可フロー専用・再プレイ不可設計）
  - アイテム用: **Sheets 由来のコード**（名簿シートの列値）
- **照合方式（重要）**: スキャン照合は **端末内ミラー（IndexedDB）のみ**。通信経由の照合 API は意図的に廃されており（scan.vue 冒頭コメント参照）、記録は端末キューにためて `/api/scan-offline-flush` で確定（サーバーがその時点のシート値を読んでから書く）。
- **オフライン基盤**: `app/utils/offlineStore.ts`（IndexedDB キュー・画面を閉じても残る）＋ `shared/utils/offline.ts`（照合・フラッシュロジック）。**M5 で必要な「ためた記録キュー」は hinotike に既にある**。
- **データセット**: `/sync` で複数 Spreadsheet 定義を保持し、「データの取り込み」で端末にコピー。スキャンは取り込み済みミラーに対して走る。

## 2. HUB 側（已完成）との接続点

| 項目 | HUB の仕様 |
|---|---|
| エンドポイント | `POST https://hinogaku-hub.hinogakupta.workers.dev/api/event/<eventId>/checkin` |
| 認証 | `Authorization: Bearer <HUB_TOKEN>`（端末に置くと漏洩リスク → 要検討、§5-Q5） |
| 本文 | `{ "number": "受付番号", "window": "窓口" }` |
| 応答 | `recorded`（初回・券面投入）/ `done`（記録済み）/ `unknown`（該当なし・ヒアリング案内） |
| 冪等性 | DO claim により二重記録なし。**再送安全**（オフラインキューの再投入と相性が良い） |
| 応答時間 | 実測 p95 ≈ 1.2s（M7 リハーサル 50/50 成功・GO 判定） |

## 3. 統合案（3 択）

### 案 A: scan.vue に「HUB 受付」モードを追加（推奨）
- 記録モードの後に `onDetected` で HUB へ POST。応答（recorded/done/unknown + 名前）をカード表示。
- オフライン時は既存の offlineStore と同じ要領で `{number, window, ts}` をキューし、通信復帰で順次再送（冪等のため安全）。
- 長所: 既存のスキャン運用（モード切替・確認カード）に乗る。短所: scan.vue（868 行超）の変更が必要。

### 案 B: 独立ページ `app/pages/hub-checkin.vue` を新設
- 受付専用ページ（QrScanner 再利用 + HUB POST のみ）。scan.vue に非接触で、最も低リスク。
- 長所: 既存機能への影響ゼロ・即着手可。短所: 運用がページ増える（受付専用端末としてならむしろ自然）。

### 案 C: サーバー側（scan-offline-flush）で HUB へ中継
- 記録確定時にサーバーが HUB checkin も叩く。スマホ UI 変更不要。
- 長所: 変更最小。短所: **印刷が「確定」まで遅れる**（スキャン即時印刷にならない）。受付の即時性という目的には不向き。

** recommendation: 受付端末として使うなら案 B（専用ページ）を最初に動かし、慣れたら案 A へ統合。**

## 4. 実装スケッチ（案 B・参考）

```ts
// POST 1回 + 失敗時 1回再試行。离线時はキューへ
export async function hubCheckin(number: string, window: string): Promise<HubCheckinResult> {
  const body = JSON.stringify({ number, window })
  const headers = { Authorization: `Bearer ${HUB_TOKEN}`, 'Content-Type': 'application/json' }
  const url = `${HUB_URL}/api/event/${EVENT_ID}/checkin`
  try {
    const r = await fetch(url, { method: 'POST', headers, body })
    return await r.json() as HubCheckinResult   // {status:'recorded'|'done'|'unknown', ...}
  } catch {
    // 通信断 → offlineStore 風キューに {number, window, ts} を積む
    // 復帰時に順次再送（HUB 側が冪等なので二重印刷しない）
    return { status: 'queued' }
  }
}
```

QR からは `number` を取り出す必要がある（次の項の仕様決定）。

## 5. 論点 → **2026-12-26 にすべて決定**（詳細は §7）

1. **QR の中身（最重要）**: 受付券 QR に何を入れるか → **決定: `テナント|イベントコード|申込番号`**
   （hinogakuforms の既存 qr_payload 形式を踏襲。§7-D1）
2. **窓口（window）の決め方**: 受付端末ごとに固定 / 画面で選択 / QR に埋め込み →
   **決定: 端末ごとに固定（VMS 受付画面で設定・localStorage 保存。QR には載せない）**（§7-D2）
3. **ミラー取り込みとの関係**: HUB 照合に一本化 or hinotike 側の取り込みを残す →
   **決定: VMS 受付は HUB 照合に一本化。hinotike のミラー運用（照会・記録モード）は既存のまま温存**（§7-D3）
4. **オフライン時の PRINT 遅延**: 通信断中は印刷も遅れる →
   **決定: オンライン前提で構築（地下のオフライン運用は今回あきらめる。Wi-Fi ルータでローカル网络は張るが印刷は HUB 経由）**（§7-D4）
5. **HUB_TOKEN の端末配置**: ~~受付端末にトークンを置く方法~~ **2026-12-25 に方針確定**:
   スキャン担当は **hinotike の認証認可（Supabase + Google OAuth・役員とは別 membership）** を使う。
   したがってトークン配置ではなく、**hinotike のセッション JWT を HUB が検証**する方向
   （auth-login-design.md 参照）。HUB 側は checkin エンドポイントに JWT 検証経路の追加が必要（**2026-12-26 実装済み・§7**）。
   漏洩時の影响は「本人の権限範囲の受付記録」に限定され、共有トークン方式より安全。

## 6. （旧）未実施の理由 → 解消

scan.vue はユーザーの動作中アプリのコア（モード・ミラー・オフライン・確認カードが絡む）であり、
仕様決定前に手を入れると手戻り・破損リスクが高かった → **仕様決定済み（§5）・別ページ実装で影響ゼロ（§7）**。

## 7. 2026-12-26 の決定と実装

### 決定（ユーザー確認）

- **D1 QR 形式**: `テナント|イベントコード|申込番号`（例: `hinogaku|tfd2026|12`）。
  **hinogakuforms の qr_payload と同一形式**（`server/utils/submitRun.ts` の `${tenant}|${code}|${no}`）。
  slack2mail のメール添付 QR も同じ形式の列値になるよう運用する（slack2mail 本体の改修は不要:
  `((( QR:列名 )))` で列値がそのまま QR になるため、名簿に形式列を式で持たせる）。
  窓口・氏名・チェックデジットは QR に載せない（照合は HUB が名簿で行い、unknown は誘導文言を返す）。
- **D2 窓口**: QR に埋め込まず **受付端末ごとに固定**。VMS 受付画面で設定し localStorage に保存（再訪後も維持）。
- **D3 ミラーとの関係**: VMS 受付は **HUB 照合に一本化**（ミラー取込みなし）。hinotike 既存の
  照会・記録モード（ミラー運用）は**そのまま温存**（「今までできたことはそのままできる」方針）。
- **D4 オンライン前提**: 地下のオフライン印刷は今回あきらめる。现场に Wi-Fi ルータをbring込み、
  印刷は HUB 上（インターネット接続あり）を前提とする。ネットワーク一瞬の断は
  hinotike 側の 1 回再試行で吸収（HUB checkin は冪等なので再送安全）。

### 実装（2026-12-26・このリポジトリ + hinotike リポジトリ）

**HUB（hinogakuvms/hub）**:
- `src/auth.ts`: `checkScanner()` を追加。hinotike Supabase プロジェクト
  （`HINOTIKE_SUPABASE_URL`・vars）の JWKS で署名検証 + **`is_registered_user()` RPC を本人トークン+RLS で呼ぶ**
  （hinotike 側の requireRegisteredUser と同じ认可。revoke も即反映）。JWKS cache はプロジェクト単位に一般化。
- `src/index.ts`: `/api/event/*/checkin|search` のゲートで **HUB_TOKEN + スキャン JWT の両立**を受理
  （RUNNER はトークンのまま・DO 中継 route＝印刷キュー等にはスキャン JWT を通さない）。
  **CORS**: 許可 Origin（`SCAN_CORS_ORIGINS`・既定 hinotike 本番ホスト）に preflight と応答ヘッダーを付与。
  受付ログにスキャン JWT 経由のときだけ **操作者 email を5列目**（`LOG_HEADER` 拡張）。
- `wrangler.toml`: vars 3 つ追加（公開鍵のみ・secret ではない）。型チェック済み・
  wrangler dev で preflight/401/トークン経路/DO route 遮断を確認済み。
  **2026-12-26 本番デプロイ済み**（Version c85b9604・本番で preflight/401 実測）。

**hinotike（別リポジトリ）**:
- `shared/utils/hub.ts`（新設）: QR payload パーサ（`parseCheckinPayload`・受付QR以外の形式は拒む）
  + `hubCheckin`/`hubSearch` クライアント（1回再試行・friendly エラー変換）。単体テスト 5 件追加。
- `app/pages/hub-scan.vue`（新設・**VMS 受付モード**）: QrScanner（連続）→ 解析 → HUB POST →
  結果カード（recorded=券面フィールド表示 / done=「印刷済み」と案内 / unknown=ヒアリング誘導）+
  セッションサマリ + 番号検索（QR が読めないとき）+ 窓口設定。**既存ページへの影響ゼロ**。
  入口: BottomNav「管理」dropdown の「VMS受付」と /scan 管理欄のリンク。
- `app/components/BottomNav.vue`: 管理 dropdown に「VMS受付」追加。`app/pages/scan.vue`: 管理欄に導線リンク追加。
- `nuxt.config.ts`: `runtimeConfig.public.hubUrl`（dev で wrangler dev を指すとき用上書き。既定は本番 URL）。
- 認証: hinotike のセッション（Supabase cookie）の access_token をそのまま Bearer で使用。
  **HUB_TOKEN の配布はスキャン担当には不要**。vue-tsc 型チェック・vitest 257 件・本番ビルド 모두通過。
  **2026-12-26 main へ push → GitHub Actions（テスト・型チェック・ビルド込み）で本番デプロイ済み**
  （/hub-scan は認証ミドルウェア保護下で配信用確認済み）。

### 運用フロー（確定）

1. hinogakuforms 経路: 完了画面/確認メールの QR（`tenant|code|no`）がそのまま受付券になる
2. slack2mail 経路: 名簿（フラットシート）に `tenant|code|no` 形式の式列を置き、メール本文の
   `((( QR:列名 )))` マーカーで添付（hinogakuforms 未登録の人にも同様に届く）
3. 受付端末: hinotike でログイン → 「VMS受付」を開く → 窓口番号を指定（端末固定）→ QR を連続スキャン
4. HUB が照合・冪等判定 → 受付ログ（操作者 email 付き）→ 印刷キュー → RUNNER が PAX 印刷

### 残作业

- ~~デプロイ~~ **完了**（2026-12-26: hub は `npm run deploy`・hinotike は push で CI デプロイ。
  hinogakuvms は git remote 未設定のため push ではなく手動デプロイ）
- ~~実機確認（スキャン側）~~ **完了**（2026-12-26 10:41 JST・本番 `tfd2026test` で実地確認:
  受付番号7＝櫻井健治さん（日野学園保護者）が `recorded`、操作者 email が受付ログに
  残り **JWT 検証経路が本番動作を证实**。誤った QR はエラー表示、hinotike 画面には
  氏名等の券面フィールドが表示された。受付ログは新5列ヘッダー（操作者列）で新規作成）
- **印刷 end-to-end（RUNNER 経由のactual印刷）と M7 リハーサルは未実施**
- slack2mail 側の名簿への形式列追加（式列）は Google 側作業