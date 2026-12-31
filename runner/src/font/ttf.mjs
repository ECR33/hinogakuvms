/**
 * 日本語テキスト → ビットマップ ラスタライザ（P5）
 *
 * 1 行のテキストを 1bit ビットマップへ描画する（Brother QL ラスタ印刷用）。
 * フォント解析は opentype.js（纯JS・SEA 配布にfriendly）に委譲し、
 * ラスタライズは自前のスキャンライン填充（非ゼロ winding）で行う。
 * 旧実装（自前 glyf パーサ）は「口」の contour 読みが外れる問題があったため
 * 解析を opentype.js に置き換えて構造的に解消した（2026-12-31・ユーザー決定）。
 *
 * - Bold: 呼び出し側が Bold 字体のインスタンスを別途ロードして選ぶ
 *   （このモジュールは 1 字体あたり 1 インスタンス）。
 * - Italic / underline: renderText の opts で適用。
 * - 座標系: opentype.js getPath はキャンバス流（y 下向き・ベースライン指定 y）。
 *   ここではベースライン y=0 で描画し、tight ビットマップへ正規化する。
 */
import opentype from "opentype.js";

// ---- スキャンライン填充（非ゼロ winding） ----
// bitmap: Uint8Array(W*H) 0/1。polys: [[ [x,y],... ], ...]（px・y 下向き・各 polygon は暗黙に閉じる）
function fillPolylines(bitmap, W, H, polys) {
  const edges = [];
  for (const poly of polys) {
    const n = poly.length;
    if (n < 2) continue;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      if (a[1] === b[1]) continue; // 水平辺はスキップ
      edges.push({ x0: a[0], y0: a[1], x1: b[0], y1: b[1], dir: a[1] < b[1] ? 1 : -1 });
    }
  }
  if (edges.length === 0) return;
  for (let y = 0; y < H; y++) {
    const yc = y + 0.5;
    const xs = [];
    for (const e of edges) {
      const ymin = Math.min(e.y0, e.y1), ymax = Math.max(e.y0, e.y1);
      if (yc >= ymin && yc < ymax) {
        const t = (yc - e.y0) / (e.y1 - e.y0);
        xs.push({ x: e.x0 + t * (e.x1 - e.x0), dir: e.dir });
      }
    }
    if (xs.length === 0) continue;
    xs.sort((p, q) => p.x - q.x);
    let wind = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      wind += xs[i].dir;
      if (wind !== 0) {
        const x0 = Math.max(0, Math.ceil(xs[i].x - 0.5));
        const x1 = Math.min(W - 1, Math.ceil(xs[i + 1].x - 0.5) - 1);
        for (let x = x0; x <= x1; x++) bitmap[y * W + x] = 1;
      }
    }
  }
}

/** opentype.js パスコマンド（M/L/C/Q/Z）→ 輪郭（C/Q は折れ線へ平坦化） */
function commandsToContours(commands) {
  const contours = [];
  let cur = null;
  let lx = 0, ly = 0;
  const pushCur = () => { if (cur && cur.length > 2) contours.push(cur); cur = null; };
  for (const cmd of commands) {
    switch (cmd.type) {
      case "M":
        pushCur();
        cur = [[cmd.x, cmd.y]];
        lx = cmd.x; ly = cmd.y;
        break;
      case "L":
        if (!cur) cur = [[lx, ly]];
        cur.push([cmd.x, cmd.y]);
        lx = cmd.x; ly = cmd.y;
        break;
      case "Q": {
        if (!cur) cur = [[lx, ly]];
        const N = 12;
        for (let s = 1; s <= N; s++) {
          const t = s / N, mt = 1 - t;
          cur.push([
            mt * mt * lx + 2 * mt * t * cmd.x1 + t * t * cmd.x,
            mt * mt * ly + 2 * mt * t * cmd.y1 + t * t * cmd.y,
          ]);
        }
        lx = cmd.x; ly = cmd.y;
        break;
      }
      case "C": {
        if (!cur) cur = [[lx, ly]];
        const N = 16;
        for (let s = 1; s <= N; s++) {
          const t = s / N, mt = 1 - t;
          cur.push([
            mt * mt * mt * lx + 3 * mt * mt * t * cmd.x1 + 3 * mt * t * t * cmd.x2 + t * t * t * cmd.x,
            mt * mt * mt * ly + 3 * mt * mt * t * cmd.y1 + 3 * mt * t * t * cmd.y2 + t * t * t * cmd.y,
          ]);
        }
        lx = cmd.x; ly = cmd.y;
        break;
      }
      case "Z":
        pushCur();
        break;
    }
  }
  pushCur();
  return contours;
}

export function loadFont(bytes) {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const ot = opentype.parse(ab);
  return new Font(ot);
}

class Font {
  constructor(ot) {
    this.ot = ot;
    this.unitsPerEm = ot.unitsPerEm;
  }

  /**
   * 1 行テキストを tight ビットマップへ。
   * @param {string} text
   * @param {number} sizePx  フォント高さ（px・em サイズ）
   * @param {object} opts { italic?:boolean, underline?:boolean }
   * @returns {{ width:number, height:number, bits:Uint8Array, baselineY:number }}
   *   baselineY: ビットマップ内のベースライン y（行整合・下線用）
   */
  renderText(text, sizePx, opts = {}) {
    const str = String(text ?? "");
    if (!str) return { width: 1, height: 1, bits: new Uint8Array(1), baselineY: 0 };
    const path = this.ot.getPath(str, 0, 0, sizePx);
    let contours = commandsToContours(path.commands);
    // italic ちじょうし（ベースライン y=0 基準・高いほど右へ）: x += shear*(0 - y)
    if (opts.italic) {
      const shear = 0.2;
      contours = contours.map((c) => c.map(([x, y]) => [x + shear * (0 - y), y]));
    }
    // bounding box
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of contours) for (const [x, y] of c) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (!isFinite(minX) || !isFinite(minY)) return { width: 1, height: 1, bits: new Uint8Array(1), baselineY: 0 };
    const M = 1; // 余白（端の欠け防止）
    const W = Math.max(1, Math.ceil(maxX - minX) + 2 * M);
    const H = Math.max(1, Math.ceil(maxY - minY) + 2 * M);
    const bitmap = new Uint8Array(W * H);
    const polys = contours.map((c) => c.map(([x, y]) => [x - minX + M, y - minY + M]));
    fillPolylines(bitmap, W, H, polys);
    const baselineY = (0 - minY) + M; // ビットマップ内のベースライン位置
    if (opts.underline) {
      const uy = Math.min(H - 1, Math.round(baselineY) + 2);
      const row = uy * W;
      for (let x = 0; x < W; x++) bitmap[row + x] = 1;
    }
    return { width: W, height: H, bits: bitmap, baselineY };
  }
}