/**
 * printers/raster.mjs の検証（P5・実機送信を伴わないオフライン検証）。
 *
 * 1) コマンド列の骨格が brother_ql 参照と一致（先頭シーケンス・ESC i z 値・行構造・終端）。
 * 2) ラスタ行のミラー packed が正しい（左端インク → 送信先頭側は空・末尾側へ）。
 * 3) 高さクランプ（最短 150 dot）と総長公式。
 * 4) landscape 転置写像。
 * 5) DEFAULT_DESIGN の実デザイン＋実フォントで組立に失敗しない（サイズ妥当）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { renderCanvas, buildQlJob, DOTS_PER_ROW, ROW_BYTES } = await import("../src/printers/raster.mjs");
const { renderLabel, DEFAULT_DESIGN } = await import("../src/renderer.mjs");
const { loadFont } = await import("../src/font/ttf.mjs");

const dir = new URL("../assets/fonts/", import.meta.url);
const fonts = {
  regular: loadFont(fs.readFileSync(new URL("NotoSansJP-Regular.ttf", dir))),
  bold: loadFont(fs.readFileSync(new URL("NotoSansJP-Bold.ttf", dir))),
};

const findSeq = (bytes, seq, from = 0) => {
  for (let i = from; i <= bytes.length - seq.length; i++) {
    let ok = true;
    for (let j = 0; j < seq.length; j++) if (bytes[i + j] !== seq[j]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
};

const synthetic = (over = {}) => ({
  designName: "test",
  orientation: "portrait",
  tapeWidthMm: 62,
  lengthMm: 20,
  autoCut: false,
  commands: [{ kind: "box", xMm: 2, yMm: 2, widthMm: 4, heightMm: 4, thicknessMm: 1 }],
  ...over,
});

test("コマンド列の骨格（先頭〜ESC i d まで・autoCut なし）", () => {
  const bytes = buildQlJob(synthetic(), fonts);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x1b, 0x69, 0x61, 0x01]); // ESC i a 01
  const invalidate = bytes.subarray(4, 404);
  assert.ok(invalidate.every((v) => v === 0), "invalidate 400×0x00");
  assert.deepEqual([...bytes.subarray(404, 406)], [0x1b, 0x40]); // ESC @
  assert.deepEqual([...bytes.subarray(406, 410)], [0x1b, 0x69, 0x61, 0x01]);
  assert.deepEqual([...bytes.subarray(410, 413)], [0x1b, 0x69, 0x53]); // ESC i S
  const pz = findSeq(bytes, [0x1b, 0x69, 0x7a]);
  assert.ok(pz >= 0, "ESC i z が無い");
  assert.equal(bytes[pz + 3], 0x8e | 0x40, "flags（valid+3項目+hq=0x40・brother_ql 既定 hq=True）");
  assert.equal(bytes[pz + 4], 0x0a, "mtype 連続tape");
  assert.equal(bytes[pz + 5], 62, "mwidth 62mm");
  assert.equal(bytes[pz + 6], 0, "mlength 0（連続）");
  const canvas = renderCanvas(synthetic(), fonts);
  const rnum = bytes[pz + 7] | (bytes[pz + 8] << 8) | (bytes[pz + 9] << 16) | (bytes[pz + 10] << 24);
  assert.equal(rnum, canvas.height, "rnumber = ラスタ行数");
  assert.equal(bytes[pz + 11], 0);
  assert.equal(bytes[pz + 12], 0);
  const pk0 = findSeq(bytes, [0x1b, 0x69, 0x4b]);
  assert.deepEqual([...bytes.subarray(pk0, pk0 + 4)], [0x1b, 0x69, 0x4b, 0x00], "autoCut なし → ESC i K 0x00");
  const pd = findSeq(bytes, [0x1b, 0x69, 0x64]);
  assert.equal(bytes[pd + 3], 35, "margin 35 ドット LE 下位");
  assert.equal(bytes[pd + 4], 0);
});

test("autoCut あり → ESC i M 0x40 + ESC i A 01 + ESC i K 0x08", () => {
  const bytes = buildQlJob(synthetic({ autoCut: true }), fonts);
  const pm = findSeq(bytes, [0x1b, 0x69, 0x4d]);
  assert.ok(pm >= 0 && bytes[pm + 3] === 0x40, "ESC i M bit6");
  const pa = findSeq(bytes, [0x1b, 0x69, 0x41]);
  assert.ok(pa >= 0 && bytes[pa + 3] === 0x01, "ESC i A 1");
  const pk = findSeq(bytes, [0x1b, 0x69, 0x4b]);
  assert.ok(pk >= 0 && bytes[pk + 3] === 0x08, "ESC i K bit3（末端カット）");
  assert.ok(pm < pa && pa < pk, "順序 M → A → K");
});

test("行構造と総長（行 = g 00 5A + 90B・終端 0x1A）", () => {
  const bytes = buildQlJob(synthetic(), fonts);
  const canvas = renderCanvas(synthetic(), fonts);
  const pd = findSeq(bytes, [0x1b, 0x69, 0x64]);
  const rowStart = pd + 5; // ESC i d + 2B の直後
  assert.deepEqual([...bytes.subarray(rowStart, rowStart + 3)], [0x67, 0x00, 0x5a], "先頭行マーカー");
  assert.equal(bytes.length, rowStart + canvas.height * (3 + ROW_BYTES) + 1, "総長公式");
  assert.equal(bytes[bytes.length - 1], 0x1a, "終端 = 最終ページ");
});

test("ミラー packed（左端インクは送信末尾側・送信先頭は空）", () => {
  // box x=2..6mm → dot 23..69（scale=720/62≈11.613）。canvas 行 23 に上辺。
  const bytes = buildQlJob(synthetic(), fonts);
  const canvas = renderCanvas(synthetic(), fonts);
  assert.equal(canvas.bits[23 * DOTS_PER_ROW + 23], 1, "canvas 左端にインク（前提）");
  const pd = findSeq(bytes, [0x1b, 0x69, 0x64]);
  const rowStart = pd + 5;
  const line23 = bytes.subarray(rowStart + 23 * 93 + 3, rowStart + 23 * 93 + 3 + ROW_BYTES);
  // dot 23 は送信 i=719-23=696 → byte 87 bit7。dot 69 は i=650 → byte 81。
  assert.notEqual(line23[87] & 0x80, 0, "左端インクがミラー後・送信 byte87 bit7 に在る");
  assert.ok(line23.slice(0, 80).every((v) => v === 0), "右側（dot>640）は空 → 送信先頭 80B は空");
});

test("高さクランプ（最短 150 dot）", () => {
  const bytes = buildQlJob(synthetic({ lengthMm: 5 }), fonts);
  const canvas = renderCanvas(synthetic({ lengthMm: 5 }), fonts);
  assert.equal(canvas.height, 150);
  const pd = findSeq(bytes, [0x1b, 0x69, 0x64]);
  assert.equal(bytes.length, pd + 5 + 150 * 93 + 1);
});

test("landscape は転置（design x=送紙方向→行）", () => {
  const label = synthetic({
    orientation: "landscape",
    lengthMm: 40,
    commands: [{ kind: "box", xMm: 5, yMm: 5, widthMm: 10, heightMm: 8, thicknessMm: 1 }],
  });
  const canvas = renderCanvas(label, fonts);
  // design x 5mm..15mm → 行 58..174・design y 5mm..13mm → 列 58..152
  assert.equal(canvas.bits[58 * DOTS_PER_ROW + 58], 1, "転置後の corner にインク");
  assert.equal(canvas.bits[10 * DOTS_PER_ROW + 58], 0, "送紙方向 10mm 位置（範囲外）は空");
});

test("DEFAULT_DESIGN＋実フィールドで組立成功（サイズ妥当）", () => {
  const label = renderLabel(DEFAULT_DESIGN, {
    よみがな: "ひのがくブイエムエス",
    カテゴリ: "一般",
    受付番号: "042",
    到着時刻: "2026-12-31T21:00:00+09:00",
  });
  const bytes = buildQlJob(label, fonts);
  const canvas = renderCanvas(label, fonts);
  const ink = canvas.bits.reduce((a, v) => a + v, 0);
  assert.ok(ink > 500, `インク极少（${ink}）`);
  assert.equal(bytes.length, findSeq(bytes, [0x1b, 0x69, 0x64]) + 5 + canvas.height * 93 + 1);
  assert.ok(bytes.length > 20000, "ラスタ本体が存在しない");
});