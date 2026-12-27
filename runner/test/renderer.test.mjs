/**
 * renderer.mjs のテスト（P4・2026-12-27）
 * 実行: node --test test/  （runner/package.json の npm test）
 *
 * 設計ドキュメント §4.2 の要件を網羅する:
 *  - 幾何は DESIGNER プレビューのミラー（fontSizeMm/rowHeightMm/applyFormat/wMode/align）
 *  - 未知 field は空欄・ellipsis 切り詰め・graphics・orientation（portrait/landscape）
 *  - ASCII 検証描画（mock 出力）が内容と位置を概観できる
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  fontSizeMm, rowHeightMm, applyFormat, rowText, measureTextMm, truncateMm,
  normalizeDesign, renderLabel, renderAscii, DEFAULT_DESIGN, MARGIN_MM,
} from "../src/renderer.mjs";

const DESIGN = {
  id: "t1", name: "テスト",
  label: { continuous: true, autoCut: true, widthMm: 62 },
  fontSizesMm: { large: 9, base: 6, small: 5 },
  rows: [
    { field: "よみがな", style: { size: "large", bold: true }, xMm: 2, yMm: 2, wMode: "roll" },
    { prefix: "受付 ", field: "受付番号", xMm: 2, yMm: 18, wMode: "mm", wMm: 30 },
  ],
};

const FIELDS = {
  よみがな: "ひらがな", // 4字×9mm(large)=36mm ≤ 62mm（roll 幅に収まる想定）
  受付番号: "001",
  到着時刻: "2026-12-27T10:05:00+09:00",
};

test("fontSizeMm: size 指定→fontSizesMm・省略 base→先頭→6（DESIGNER ミラー）", () => {
  const d = normalizeDesign(DESIGN);
  assert.equal(fontSizeMm({ style: { size: "large" } }, d), 9);
  assert.equal(fontSizeMm({}, d), 6); // base
  assert.equal(fontSizeMm({ style: { size: "不明" } }, { fontSizesMm: { x: 7 } }), 7); // 先頭
  assert.equal(fontSizeMm({}, { fontSizesMm: {} }), 6); // 既定 6
});

test("rowHeightMm: fs*1.5+1（DESIGNER ミラー）", () => {
  const d = normalizeDesign(DESIGN);
  assert.equal(rowHeightMm({ style: { size: "large" } }, d), 9 * 1.5 + 1); // 14.5
  assert.equal(rowHeightMm({}, d), 6 * 1.5 + 1); // 10
});

test("applyFormat: 日時風のみトークン置換・非日時はそのまま（DESIGNER ミラー）", () => {
  assert.equal(applyFormat("2026-12-27T10:05:00+09:00", "hh:mm"), "10:05");
  assert.equal(applyFormat("2026-12-27", "YYYY/MM/DD"), "2026/12/27");
  assert.equal(applyFormat("001", "hh:mm"), "001"); // 受付番号的誤変換防止
  assert.equal(applyFormat("ひらがな", "hh:mm"), "ひらがな"); // fmt 無しは素通り
});

test("rowText: prefix＋field 値・未知 field は空欄（§4.2）", () => {
  assert.equal(rowText({ prefix: "受付 ", field: "受付番号" }, FIELDS), "受付 001");
  assert.equal(rowText({ field: "未知" }, FIELDS), ""); // 空欄・落とさない
  assert.equal(rowText({ text: "固定文" }, {}), "固定文");
});

test("truncateMm: 幅超過を ellipsis 切り詰め・収まるなら足さない", () => {
  const t = truncateMm("ひらがなテスト", 6, 24); // 全角6mm×5=30 > 24 → 切り詰め
  assert.ok(t.length < "ひらがなテスト".length);
  assert.ok(t.endsWith("…"));
  assert.equal(truncateMm("001", 6, 30), "001"); // 収まるならそのまま
  assert.equal(truncateMm("x", 6, 0), "");
});

test("renderLabel portrait: 位置・extents・lengthMm=maxBottom+MARGIN", () => {
  const label = renderLabel(DESIGN, FIELDS);
  assert.equal(label.orientation, "portrait");
  assert.equal(label.tapeWidthMm, 62);
  const text0 = label.commands.find((c) => c.kind === "text");
  assert.equal(text0.xMm, 2);
  assert.equal(text0.yMm, 2);
  assert.equal(text0.fontMm, 9); // large
  assert.equal(text0.bold, true);
  assert.equal(text0.text, "ひらがな");
  // maxBottom = 18 + rowHeight(base)=10 → lengthMm = 28 + 2
  assert.equal(label.lengthMm, 28 + MARGIN_MM);
  assert.equal(label.autoCut, true);
});

test("renderLabel landscape: lengthMm=maxRight+MARGIN・tapeWidthMm は widthMm（§4.2）", () => {
  // roll 行は tape 幅（62mm）を x 軸に取るため、extent 計算は mm 幅のみの行で検証する
  const land = { ...DESIGN, orientation: "landscape", rows: [
    { field: "よみがな", xMm: 2, yMm: 2, wMode: "mm", wMm: 30 },
  ] };
  const label = renderLabel(land, FIELDS);
  assert.equal(label.orientation, "landscape");
  // maxRight = 2 + wMm(30) = 32 → lengthMm = 34
  assert.equal(label.lengthMm, 32 + MARGIN_MM);
  assert.equal(label.tapeWidthMm, 62);
});

test("renderLabel graphics: line/box・既定厚 0.4・extents に反映", () => {
  const g = { ...DESIGN, graphics: [
    { kind: "line", xMm: 2, yMm: 40, widthMm: 50 },
    { kind: "box", xMm: 2, yMm: 45, widthMm: 50, heightMm: 8, cornerRadiusMm: 2 },
  ] };
  const label = renderLabel(g, FIELDS);
  const line = label.commands.find((c) => c.kind === "line");
  assert.equal(line.thicknessMm, 0.4);
  const box = label.commands.find((c) => c.kind === "box");
  assert.equal(box.cornerRadiusMm, 2);
  // maxBottom = 45 + 8 = 53 → lengthMm = 55
  assert.equal(label.lengthMm, 55);
});

test("renderLabel flow 行（位置未設定）は縦積み", () => {
  const flow = { ...DESIGN, rows: [
    { field: "よみがな" }, // xMm/yMm 無し → flow
    { field: "カテゴリ" },
  ] };
  const label = renderLabel(flow, FIELDS);
  const texts = label.commands.filter((c) => c.kind === "text");
  assert.equal(texts[0].yMm, MARGIN_MM);
  assert.ok(texts[1].yMm > texts[0].yMm); // 下に積む
});

test("DEFAULT_DESIGN: design 非供給でも描画できる（§4.2 の例に倣う）", () => {
  const label = renderLabel(null, FIELDS); // design 無し→既定補完
  assert.equal(label.designName, "RUNNER 既定");
  assert.ok(label.commands.length >= 4);
  const arrival = label.commands.find((c) => c.kind === "text" && c.text.startsWith("10:"));
  assert.ok(arrival); // 到着時刻 hh:mm フォーマット済み
});

test("renderAscii: 内容と位置の概観が出る（mock 検証用）", () => {
  const label = renderLabel(DESIGN, FIELDS);
  const art = renderAscii(label);
  const lines = art.split("\n");
  assert.ok(lines.length >= 2);
  assert.ok(art.includes("ひらがな")); // 内容の確認
  assert.ok(art.includes("受付 001"));
  // landscape でも破綻しない
  const artL = renderAscii(renderLabel({ ...DESIGN, orientation: "landscape" }, FIELDS));
  assert.ok(artL.includes("ひらがな"));
});