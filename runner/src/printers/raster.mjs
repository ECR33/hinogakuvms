/**
 * Brother QL ラスタエンコーダ（P5）
 *
 * LabelJob（mm 命令列）→ QL ラスタプロトコルバイト列（QL-820NWB + DK-4205 用）。
 *
 * プロトコル出典: pklaus/brother_ql（raster.py・conversion.py。QL-820NWB 対応の
 * 実機検証済み実装）とバイト一致するよう再現した。OS 非依存・纯JS。
 *
 * 印刷 1 枚あたりのコマンド列:
 *   ESC i a 01            … ラスタモード切替
 *   00 × 400              … コマンドバッファ無効化（QL-820NWB は 400 バイト）
 *   ESC @                 … 初期化
 *   ESC i a 01            … ラスタモード切替（参考実装は二重に発行）
 *   ESC i S               … ステータス要求
 *   ESC i z <10B>         … メディア＋品質（連続テープ mtype=0x0A / 幅62mm / 行数<4B LE>）
 *   ESC i M 0x40          … オートカット有効（bit6）  … label.autoCut のときのみ
 *   ESC i A 0x01          … 1 枚ごとにカット         … 同上
 *   ESC i K <flags>       … 拡張モード（bit3=ページ末端でカット）
 *   ESC i d <2B LE>       … マージン 35 ドット（DK-4205 連続用の feed_margin）
 *   g 00 5A <90B> × 行数  … ラスタ行（720 ピン・左右ミラー・MSB first）
 *   0x1A                  … 最終ページ（印刷＋送紙）
 *
 * 座標写像（P5 校正対象・docs §4.2）:
 *   キャンバスはヘッド幅 720 ドット（60.96mm @300dpi）。デザイン mm 空間は
 *   一様スケール scale = 720 / tapeWidthMm で写像（62mm テープなら 11.613 dot/mm）。
 *   公称 300dpi（11.811 dot/mm）との差 ~1.7% は実機校正で確定する定数扱い。
 *   portrait: x=テープ幅方向（キャンバス横）・y=送紙方向（行）。
 *   landscape: x=送紙方向（行）・y=テープ幅方向（キャンバス横）→ 転置写像。
 */

import { measureTextMm } from "../renderer.mjs";

export const DOTS_PER_ROW = 720;   // ヘッド幅（90 バイト × 8）
export const ROW_BYTES = DOTS_PER_ROW / 8;
export const NOMINAL_DOTS_PER_MM = 300 / 25.4; // 公称 300dpi（校正の参照値）
const MIN_HEIGHT_DOTS = 150;   // 12.7mm（QL 最短ラベル）
const MAX_HEIGHT_DOTS = 11811; // 1000mm（QL 最長）
const DEFAULT_MARGIN_DOTS = 35; // DK-4205 連続tape の feed_margin（brother_ql ラベル "62"）
const DEFAULT_INVALIDATE_BYTES = 400; // QL-820NWB 固有

/**
 * LabelJob → ドットキャンバス（720 幅 × H 行・Uint8Array 0/1）。
 * テスト・プレビュー・ASCII 検証にも使う。
 * @param {object} label  LabelJob（renderer.mjs renderLabel の出力）
 * @param {object} fonts  { regular, bold }（font/ttf.mjs loadFont のインスタンス）
 */
export function renderCanvas(label, fonts) {
  const landscape = label.orientation === "landscape";
  const scale = DOTS_PER_ROW / label.tapeWidthMm;
  const W = DOTS_PER_ROW;
  let H = Math.round(label.lengthMm * scale);
  H = Math.max(MIN_HEIGHT_DOTS, Math.min(MAX_HEIGHT_DOTS, H));
  const bits = new Uint8Array(W * H);

  const fillRect = (x0, y0, w, h) => {
    const rx = Math.max(0, Math.round(x0)), ry = Math.max(0, Math.round(y0));
    const rx1 = Math.min(W, Math.round(x0 + w)), ry1 = Math.min(H, Math.round(y0 + h));
    for (let y = ry; y < ry1; y++)
      for (let x = rx; x < rx1; x++) bits[y * W + x] = 1;
  };
  // テキストは glyph ビットマップの向きを持つためピクセル単位で写像（landscape は転置）
  const blitText = (src, sw, sh, x0, y0) => {
    const bx = Math.round(x0), by = Math.round(y0);
    for (let dy = 0; dy < sh; dy++) {
      for (let dx = 0; dx < sw; dx++) {
        if (!src[dy * sw + dx]) continue;
        const cx = landscape ? bx + dy : bx + dx; // 転置: bitmap 幅 → 行方向
        const cy = landscape ? by + dx : by + dy;
        if (cx < 0 || cx >= W || cy < 0 || cy >= H) continue;
        bits[cy * W + cx] = 1;
      }
    }
  };

  for (const cmd of label.commands) {
    if (cmd.kind === "text") {
      const font = cmd.bold ? fonts.bold : fonts.regular;
      const sizePx = Math.max(8, Math.round(cmd.fontMm * scale));
      const r = font.renderText(cmd.text, sizePx, {
        italic: !!cmd.italic,
        underline: !!cmd.underline,
      });
      // align オフセット（mm・measureTextMm 近似は DESIGNER 整合・renderer.mjs alignX と同式）
      const wMm = measureTextMm(cmd.text, cmd.fontMm);
      let xMm = cmd.xMm;
      if (cmd.align === "center") xMm += Math.max(0, (cmd.boxWidthMm - wMm) / 2);
      if (cmd.align === "right") xMm += Math.max(0, cmd.boxWidthMm - wMm);
      if (landscape) blitText(r.bits, r.width, r.height, cmd.yMm * scale, cmd.xMm * scale);
      else blitText(r.bits, r.width, r.height, xMm * scale, cmd.yMm * scale);
    } else if (cmd.kind === "line") {
      const t = Math.max(1, Math.round(cmd.thicknessMm * scale));
      if (landscape) fillRect(cmd.yMm * scale, cmd.xMm * scale, t, cmd.lengthMm * scale);
      else fillRect(cmd.xMm * scale, cmd.yMm * scale, cmd.lengthMm * scale, t);
    } else if (cmd.kind === "box") {
      const t = Math.max(1, Math.round(cmd.thicknessMm * scale));
      // cornerRadiusMm は矩形で近似（P5 スコープ外・必要時に校正後）
      if (landscape) {
        const x = cmd.yMm * scale, y = cmd.xMm * scale; // 行=送紙, 列=テープ幅
        const w = t, h = cmd.heightMm * scale;          // 転置: 厚みが行方向
        const len = cmd.widthMm * scale;
        fillRect(x, y, len, t);            // 「上」辺（送紙開始側）
        fillRect(x, y + len - t, len, t);  // 「下」辺
        fillRect(x, y, t, h);              // 「左」辺
        fillRect(x + h - t, y, t, len);    // 「右」辺
      } else {
        fillRect(cmd.xMm * scale, cmd.yMm * scale, cmd.widthMm * scale, t);
        fillRect(cmd.xMm * scale, cmd.yMm * scale + cmd.heightMm * scale - t, cmd.widthMm * scale, t);
        fillRect(cmd.xMm * scale, cmd.yMm * scale, t, cmd.heightMm * scale);
        fillRect(cmd.xMm * scale + cmd.widthMm * scale - t, cmd.yMm * scale, t, cmd.heightMm * scale);
      }
    }
  }
  return { width: W, height: H, scale, bits };
}

/** 1 行（720 bit・左→右）を transmission 順（右→左・MSB first）に 90 バイトへパック */
function packRowMirrored(bits, rowOffset, W) {
  const row = new Uint8Array(ROW_BYTES);
  for (let i = 0; i < W; i++) {
    const src = W - 1 - i; // brother_ql は FLIP_LEFT_RIGHT 後に MSB first パック
    if (bits[rowOffset + src]) row[i >> 3] |= 0x80 >> (i & 7);
  }
  return row;
}

/**
 * LabelJob → QL ラスタプロトコル完全バイト列（印刷 1 枚分）。
 * @param {object} label LabelJob
 * @param {object} fonts { regular, bold }
 * @param {object} opts  { invalidateBytes?, marginDots?, hq? }（既定は QL-820NWB+DK-4205）
 * @returns {Uint8Array}
 */
export function buildQlJob(label, fonts, opts = {}) {
  const { width: W, height: H, bits } = renderCanvas(label, fonts);
  const invalidate = opts.invalidateBytes ?? DEFAULT_INVALIDATE_BYTES;
  const margin = opts.marginDots ?? DEFAULT_MARGIN_DOTS;
  const hq = opts.hq ?? true;
  const out = [];

  // 1) モード切替 → バッファ無効化 → 初期化 → モード切替（brother_ql 参照順序）
  out.push(0x1b, 0x69, 0x61, 0x01);
  for (let i = 0; i < invalidate; i++) out.push(0x00);
  out.push(0x1b, 0x40);
  out.push(0x1b, 0x69, 0x61, 0x01);
  // 2) ステータス要求
  out.push(0x1b, 0x69, 0x53);
  // 3) メディア＋品質（ESC i z + 10 バイト）
  //    flags = 0x80(valid) | mtype(0x02) | mwidth(0x04) | mlength(0x08) | hq(0x40)
  const mtype = 0x0a; // 連続tape（ENDLESS・brother_ql ラベル "62" と同値）
  const mwidth = Math.round(label.tapeWidthMm); // mm（62）
  const mlength = 0; // 連続（未使用）
  out.push(0x1b, 0x69, 0x7a, 0x80 | 0x02 | 0x04 | 0x08 | (hq ? 0x40 : 0x00), mtype, mwidth, mlength);
  out.push(H & 0xff, (H >> 8) & 0xff, (H >> 16) & 0xff, (H >> 24) & 0xff); // rnumber = 行数 <L>
  out.push(0x00, 0x00); // ページ番号（初页=0）＋予約
  // 4) カット（autoCut のときのみ・brother_ql は cut=True で発行）
  if (label.autoCut) {
    out.push(0x1b, 0x69, 0x4d, 0x40); // ESC i M: autocut bit6
    out.push(0x1b, 0x69, 0x41, 0x01); // ESC i A: 1 枚ごとにカット
  }
  out.push(0x1b, 0x69, 0x4b, label.autoCut ? 0x08 : 0x00); // ESC i K: bit3=末端カット
  // 5) マージン（2 バイト LE）
  out.push(0x1b, 0x69, 0x64, margin & 0xff, (margin >> 8) & 0xff);
  // 6) ラスタ行（g 00 5A + 90B・ミラー済み）
  for (let y = 0; y < H; y++) {
    out.push(0x67, 0x00, ROW_BYTES);
    const row = packRowMirrored(bits, y * W, W);
    for (let i = 0; i < ROW_BYTES; i++) out.push(row[i]);
  }
  // 7) 最終ページ（印刷＋送紙）
  out.push(0x1a);
  return Uint8Array.from(out);
}