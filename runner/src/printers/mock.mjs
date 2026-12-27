/**
 * 印刷バックエンド接口（M4 RUNNER・P4 で LabelJob 化）
 *
 * レンダラー出力（LabelJob: デザイン＋fields から組み立てた命令列＋券面寸法）を受け取り、
 * physical printer へ出力する。描画は renderer.mjs（1本・OS非依存）で済んでいるため、
 * ここは transport（§2 レイヤ③・OS差はここに閉じる）のみを担う。
 * この環境には実プリンタ（Brother QL-820NWBc 等）繋がっていないため既定は mock。
 * 実機導入時は PRINT_BACKEND 環境変数で実バックエンドへ差し替える（printers/index.mjs 参照）。
 */

/**
 * @param {object} label  renderLabel(design, fields) の出力
 *   { designName, orientation, tapeWidthMm, lengthMm, autoCut, commands }
 * @returns {Promise<void>}  印刷成功で resolve。失敗は reject（RUNNER が failed として報告）
 */

// ---- mock: 実出力せずログ＋疑似遅延（P4: 命令列＋ASCII 概観を出力して検証する） ----
export async function mockPrint(label) {
  const fs = await import("node:fs");
  const { renderAscii } = await import("../renderer.mjs");
  const head = `[mock-print] design=${label.designName} 券面 ${label.tapeWidthMm}mm(テープ幅)×${label.lengthMm}mm cut=${label.autoCut ? "あり" : "なし"} ${label.orientation} cmds=${label.commands.length}`;
  const art = renderAscii(label);
  // 実プリンタの往復を模した軽い遅延（直列キューの挙動確認用）
  await new Promise((r) => setTimeout(r, 120));
  console.log(head);
  console.log(art.split("\n").map((l) => `  |${l}`).join("\n"));
  // 監査しやすいようファイルにも追記（ASCII _art は省き要約のみ・運用では不要なら削除可）
  try {
    fs.appendFileSync(
      new URL("./print-log.txt", import.meta.url),
      `${new Date().toISOString()}  ${head}\n`,
    );
  } catch {
    /* ログ書込失敗は無視（印刷自体は成功扱い） */
  }
}

export default { name: "mock", print: mockPrint };