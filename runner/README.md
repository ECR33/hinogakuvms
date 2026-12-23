# hinogaku-runner（RUNNER）

受付PCで動く印刷プログラム（M4）。HUB の EventRoom へ SSE 接続し、受付確定ごとに券面を印刷する。

## 仕組み

```
SCAN(check-in) → HUB(EventRoom) ─┬─ SSE(print_job) ──→ RUNNER（主経路）
                                  └─ /queue poll ─────→ RUNNER（従経路・取りこぼし回復）
RUNNER ── 直列印刷（1枚ずつ） ──→ /status へ printed/failed 報告
```

- **直列キュー**: プリンタ1台前提。受信ジョブを1枚ずつ処理。
- **重複排除**: ジョブIDで重複取り込みを防止（SSEとポーリングの二重配信に強い）。
- **自動再接続**: SSE 切断時は5秒間隔で再接続。その間もポーリングが取りこぼしを回復。
- **ステータス報告**: 印刷成功 `printed` / 失敗 `failed` を HUB へ報告（SCAN の案内に反映）。

## 起動

```sh
cd runner
HUB_TOKEN=$(cat ../secrets/hub-token.txt | sed 's/.*: //') \
HUB_URL=https://hinogaku-hub.hinogakupta.workers.dev \
EVENT_ID=tfd2026 \
node src/runner.mjs
```

| 環境変数 | 既定 | 説明 |
|---|---|---|
| `HUB_TOKEN` | （必須） | HUB の Bearer トークン |
| `HUB_URL` | 本番 URL | HUB のベース URL |
| `EVENT_ID` | `tfd2026` | 対象イベント（catalog の event_code） |
| `PRINT_BACKEND` | `mock` | 印刷バックエンド（実機は要差し替え） |
| `ADMIN_PORT` | `8787` | 管理画面のポート |
| `POLL_INTERVAL_MS` | `5000` | ポーリング間隔 |

## 印刷バックエンド

既定は **mock**（実出力せずコンソール＋`src/printers/print-log.txt` へ記録）。この環境に実プリンタが未接続のため。

実機（Brother QL-820NWBc 等）導入時は `src/printers/index.mjs` に実装を追加し `PRINT_BACKEND` で切替える。接口は `print(fields) → Promise<void>` のみ守れば RUNNER 本体は変更不要。

## 管理画面

`http://localhost:8787/` で確認・操作できる:
- SSE 接続状態・最終ポーリング・印刷済/失敗/待機 件数
- ジョブ一覧（ID・状態・券面フィールド）
- **テスト印刷** / **リプリント**（ID指定・前方一致）

## 回復（runbook 準拠）

DO（EventRoom）はメモリのため再起動でキューが消え得る。冪等性の「正」は LEDGER の受付ログ。
キュー喪失時の回復は **リプリント**（管理画面）と SCAN のためた記録（M5）で行う。

## 検証済み（2026-12-24・本番 HUB に対して実測）

- check-in → SSE 受信 → mock 印刷 → `status=printed` 報告 まで一連動作確認
- 管理画面（接続状態・一覧・テスト印刷・リプリント）動作確認