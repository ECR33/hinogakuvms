/**
 * Brother QL-820NWB transport（P5）— 生 TCP 9100 送信。
 *
 * OS 差は本モジュール＋raster.mjs の送信部に閉じる（§2 レイヤ③）。
 * ホスト指定: PRINTER_HOST 環境変数が最優先。未設定時は自マシン の /24
 * を並列ポート 9100 プローブ（300ms）してオープンホストを探す
 * （設計ドキュメント §3・検出結果はプロセス内キャッシュ）。
 *
 * 印刷は LabelJob → buildQlJob（raster.mjs）のバイト列を丸ごと送信し、
 * プリンタが接続を閉じるまで待つ（参考実装.same。失敗は reject →
 * RUNNER が failed として HUB に報告）。
 */

import net from "node:net";
import os from "node:os";
import fs from "node:fs";
import { loadFont } from "../font/ttf.mjs";
import { buildQlJob } from "./raster.mjs";

const PRINTER_PORT = 9100;
const PROBE_TIMEOUT_MS = 300;
const SEND_TIMEOUT_MS = 30000;

let fonts = null;
function getFonts() {
  if (!fonts) {
    const dir = new URL("../../assets/fonts/", import.meta.url); // src/printers/ から runner/assets/
    fonts = {
      regular: loadFont(fs.readFileSync(new URL("NotoSansJP-Regular.ttf", dir))),
      bold: loadFont(fs.readFileSync(new URL("NotoSansJP-Bold.ttf", dir))),
    };
  }
  return fonts;
}

/** ホスト:ポート が開いているか（300ms・応答なしは false） */
function probeHost(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const timer = setTimeout(() => { sock.destroy(); resolve(false); }, timeoutMs);
    sock.on("connect", () => { clearTimeout(timer); sock.destroy(); resolve(true); });
    sock.on("error", () => { clearTimeout(timer); resolve(false); });
  });
}

let discoveredHost = null;
/**
 * プリンタホスト解決: PRINTER_HOST → 自 /24 の 9100 並列プローブ。
 * @returns {Promise<string>}
 */
export async function discoverHost() {
  if (discoveredHost) return discoveredHost;
  if (process.env.PRINTER_HOST) {
    discoveredHost = process.env.PRINTER_HOST;
    return discoveredHost;
  }
  // 実 LAN のみ対象（docker bridge・CGNAT/tailscale・/32・link-local を除外）
  const v4 = Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i.family === "IPv4" && !i.internal)
    .filter((i) => !/^172\.(1[6-9]|2\d|3[01])\./.test(i.address))
    .filter((i) => !/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(i.address))
    .filter((i) => !/^169\.254\./.test(i.address))
    .filter((i) => i.netmask !== "255.255.255.255");
  if (!v4.length) throw new Error("実 LAN の IPv4 アドレスが無いためサブネット検出不能");
  const own = v4[0].address;
  const base = own.split(".").slice(0, 3).join(".");
  const hosts = [];
  for (let n = 1; n <= 254; n++) {
    const h = `${base}.${n}`;
    if (h !== own) hosts.push(h);
  }
  const results = await Promise.all(hosts.map((h) => probeHost(h, PRINTER_PORT, PROBE_TIMEOUT_MS)));
  const hits = hosts.filter((_, i) => results[i]);
  if (!hits.length) {
    throw new Error(`サブネット ${base}.0/24 にポート ${PRINTER_PORT} のオープンホストなし（PRINTER_HOST で明示指定可）`);
  }
  discoveredHost = hits[0];
  console.log(`[brother] プリンタ検出: ${discoveredHost}${hits.length > 1 ? `（候補 ${hits.length} 件・先頭使用）` : ""}`);
  return discoveredHost;
}

/**
 * LabelJob を QL-820NWB へ送信（1 枚印刷）。
 * @param {object} label LabelJob
 */
export async function brotherPrint(label) {
  const bytes = buildQlJob(label, getFonts());
  const host = await discoverHost();
  const t0 = Date.now();
  await new Promise((resolve, reject) => {
    const sock = net.connect({ host, port: PRINTER_PORT });
    const timer = setTimeout(() => { sock.destroy(); reject(new Error(`印刷送信タイムアウト（${SEND_TIMEOUT_MS}ms）`)); }, SEND_TIMEOUT_MS);
    sock.on("connect", () => { sock.write(bytes, () => sock.end()); });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
    sock.on("close", () => { clearTimeout(timer); resolve(); });
  });
  console.log(`[brother] 印刷完了: ${label.designName} ${bytes.length}B → ${host} ${Date.now() - t0}ms`);
}

export default { name: "brother", print: brotherPrint };