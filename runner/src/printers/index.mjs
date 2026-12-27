/**
 * 印刷バックエンドローダー（M4 RUNNER）
 *
 * PRINT_BACKEND 環境変数で実体を切換（既定 "mock"）。
 * 実プリンタ導入時 here に実装を追加し、case に追加するだけ。
 *
 * 実機（Brother QL-820NWBc 等）の接続例（将来）:
 *   - ネットプリント:  printer の TCP 9100 等へ生データ送信
 *   - ドライバ経由:    OS の印刷コマンド（lpr 等）を spawn
 *   いずれも print(label: LabelJob) → Promise<void> の接口を守れば RUNNER 側は変更不要。
 *   LabelJob = renderer.mjs renderLabel(design, fields) の出力（命令列＋券面寸法・P4）。
 *   描画（デザイン解釈）は共通レンダラー側で済んでいるため、here は transport のみ。
 */

import mock from "./mock.mjs";

export async function loadBackend(name) {
  switch (name) {
    case "mock":
      return mock;
    // case "brother": return (await import("./brother.mjs")).default;  // 実機導入時
    default:
      throw new Error(`未知の PRINT_BACKEND: ${name}（mock を使用してください）`);
  }
}