# M5 — hinotike（SCAN 側）HUB 統合計画

作成: 2026-12-24 / 状態: **調査完了・実装は保留**（hinotike コアの設計判断が必要なため、ユーザー確認待ち）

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

## 5. ユーザー判断待ちの論点

1. **QR の中身（最重要）**: 受付券 QR に何を入れるか。候補:
   - a) 受付番号のみ（`001`）— 単純だが他 QR と衝突し得る
   - b) 名前空間付き（`hinogaku-checkin:tfd2026:001`）— イベント識別子も運べる。**推奨**
   - c) 既存アイテムコードのまま（シート由来の列値が受付番号と一致していれば変更不要）
2. **窓口（window）の決め方**: 受付端末ごとに固定（例: 端末A=窓口1）/ 画面で選択 / QR に埋め込み。
3. **ミラー取り込みとの関係**: HUB 照合に一本化するなら hinotike 側の「データの取り込み」は不要になる（または併用）。どちらの運用にするか。
4. **オフライン時の PRINT 遅延**: 通信断中は印刷も遅れる（キュー復帰後に印刷）。許容いか。
5. **HUB_TOKEN の端末配置**: ~~受付端末にトークンを置く方法~~ **2026-12-25 に方針確定**:
   スキャン担当は **hinotike の認証認可（Supabase + Google OAuth・役員とは別 membership）** を使う。
   したがってトークン配置ではなく、**hinotike のセッション JWT を HUB が検証**する方向
   （auth-login-design.md 参照）。HUB 側は checkin エンドポイントに JWT 検証経路の追加が必要（未実装）。
   漏洩時の影响は「本人の権限範囲の受付記録」に限定され、共有トークン方式より安全。

## 6. 未実施の理由

scan.vue はユーザーの動作中アプリのコア（モード・ミラー・オフライン・確認カードが絡む）であり、
上記の仕様决定（特に QR 形式と窓口の決め方）が固まるbefore に手を入れると手戻り・破損リスクが高い。
HUB 側API（checkin/search/enroll）は完成・実測済みなので、仕様决定後にはHinotike 側は小変更で接続できる。