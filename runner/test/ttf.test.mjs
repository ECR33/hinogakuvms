/**
 * font/ttf.mjs（opentype.js + スキャンライン填充）の検証（P5）。
 *
 * 旧実装（自前 glyf パーサ）では fontTools 正解 fixture との輪郭一致を
 * 検証していたが、解析を opentype.js に置き換えたため「描画結果の正しさ」
 * を中心に検証する内容へ改めた（2026-12-31・ユーザー決定）。
 *
 * 1) renderText が妥当なビットマップを返す（寸法・bit長・インク）。
 * 2) 枠＋穴の字形（口）で非ゼロ winding 填充が正しい（中央が空洞）。
 * 3) 細い字形（一）がThin として描画される。
 * 4) Bold 字体も読める・描ける。
 * 5) ASCII 概観（目視用・表示のみ）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const fontBytes = fs.readFileSync(new URL("../assets/fonts/NotoSansJP-Regular.ttf", import.meta.url));
const boldBytes = fs.readFileSync(new URL("../assets/fonts/NotoSansJP-Bold.ttf", import.meta.url));
const { loadFont } = await import("../src/font/ttf.mjs");
const font = loadFont(fontBytes);
const bold = loadFont(boldBytes);

const inkOf = (r) => r.bits.reduce((a, v) => a + v, 0);

test("font メタデータ（unitsPerEm=1000）", () => {
  assert.equal(font.unitsPerEm, 1000);
  assert.equal(bold.unitsPerEm, 1000);
});

test("renderText が妥当なビットマップを返す", () => {
  const r = font.renderText("あいうえお", 72);
  assert.ok(r.width > 0 && r.height > 0);
  assert.equal(r.bits.length, r.width * r.height);
  assert.ok(inkOf(r) > 0, "描画ピクセルが 0（空白？）");
  // tight ビットマップゆえ寸法是 glyph 依存。sizePx の概ね 0.4〜1.3 倍に収まる
  assert.ok(r.height > 72 * 0.4 && r.height < 72 * 1.3, `height=${r.height} が想定外`);
  assert.ok(r.baselineY > 0 && r.baselineY <= r.height, "baselineY 範囲外");
});

test("口 = 枠＋中央の空洞（非ゼロ winding・hole 対応）", () => {
  const r = font.renderText("口", 42);
  assert.ok(inkOf(r) > 0);
  // 中央部（35%〜65%）は空洞であるはず
  const y0 = Math.floor(r.height * 0.35), y1 = Math.floor(r.height * 0.65);
  const x0 = Math.floor(r.width * 0.35), x1 = Math.floor(r.width * 0.65);
  let center = 0, area = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) { center += r.bits[y * r.width + x]; area++; }
  }
  const density = center / area;
  assert.ok(density < 0.05, `口 の中央密度 ${density.toFixed(3)}（穴が埋まっている？）`);
  // 一方 全面は埋まっていない（= 枠である）
  assert.ok(inkOf(r) < r.width * r.height * 0.5, "口 が全面塗り（枠でない？）");
});

test("一 = 細い横帯", () => {
  const r = font.renderText("一", 30);
  assert.ok(inkOf(r) > 0);
  assert.ok(r.height <= Math.max(2, Math.round(r.width / 5)), `一 の高さ ${r.height} が过大（横帯でない？）`);
});

test("Bold 字体も読める・描ける（Regular と高さ差）", () => {
  const a = font.renderText("受付", 30);
  const b = bold.renderText("受付", 30);
  assert.ok(inkOf(a) > 0 && inkOf(b) > 0);
  assert.ok(inkOf(b) > inkOf(a), "Bold のインクが Regular を超えない（字体違い？）");
});

test("ASCII 概観で目視できる（口・あ・受付）", () => {
  const show = (text, sizePx) => {
    const r = font.renderText(text, sizePx);
    const lines = [];
    for (let y = 0; y < r.height; y += Math.max(1, Math.round(r.height / 16))) {
      let line = "";
      for (let x = 0; x < r.width; x += Math.max(1, Math.round(r.width / 40))) {
        line += r.bits[y * r.width + x] ? "#" : ".";
      }
      lines.push(line);
    }
    console.log(`--- ${text} (${sizePx}px) ${r.width}x${r.height} ink=${inkOf(r)} ---\n` + lines.join("\n"));
  };
  show("口", 42);
  show("あ", 48);
  show("受付", 40);
});