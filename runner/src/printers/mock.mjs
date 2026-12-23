/**
 * 印刷バックエンド接口（M4 RUNNER）
 *
 * 券面スナップショット（fields）を受け取り、 physical printer へ出力する。
 * この環境には実プリンタ（Brother QL-820NWBc 等）が繋がっていないため既定は mock。
 * 実機導入時は PRINT_BACKEND 環境変数で実バックエンドへ差し替える（printers/index.mjs 参照）。
 */

/**
 * @param {Record<string,string>} fields  券面に出すフィールド（しめい・カテゴリ・窓口・到着時刻など）
 * @returns {Promise<void>}  印刷成功で resolve。失敗は reject（RUNNER が failed として報告）
 */

// ---- mock: 実出力せずログ＋疑似遅延 ----
export async function mockPrint(fields) {
  const line = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .join("  ");
  // 実プリンタの往復を模した軽い遅延（直列キューの挙動確認用）
  await new Promise((r) => setTimeout(r, 120));
  console.log(`[mock-print] ${line}`);
  // 監査しやすいようファイルにも追記（運用では不要なら削除可）
  try {
    const fs = await import("node:fs");
    fs.appendFileSync(
      new URL("./print-log.txt", import.meta.url),
      `${new Date().toISOString()}  ${line}\n`,
    );
  } catch {
    /* ログ書込失敗は無視（印刷自体は成功扱い） */
  }
}

export default { name: "mock", print: mockPrint };