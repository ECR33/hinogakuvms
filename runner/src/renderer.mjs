/**
 * 券面レンダラー（P4・2026-12-27）
 *
 * デザイン JSON（TicketDesign）＋fields → プリンタ命令列（LabelJob）。
 * 純JS・OS非依存（§2 レイヤ②: デザインが何であれ描画器は1本）。
 *
 * 幾何セマンティクスは DESIGNER プレビュー（hub/src/designer-ui.ts）のミラー:
 *   fontSizeMm（style.size → fontSizesMm・省略 base→先頭→6）／rowHeightMm（fs*1.5+1）
 *   applyFormat（YYYY/MM/DD/HH/hh/mm/ss・日時風のみ変換）／wMode（fit/mm/roll）
 *   align（left/center/right）／graphics（line/box・既定厚 0.4mm）
 *   extents（maxRight/maxBottom・余白 MARGIN_MM=2）
 *
 * 命令列はデザイン mm 空間（x=横・y=縦）のまま出力し、テープ軸への写像規則を
 * label.orientation に持たせる（P5 の実機 PDL 実装がこれを Hardware 命令へ変換）:
 *   portrait:  x=テープ幅方向・y=送紙方向（label.widthMm が券面の幅）
 *   landscape: x=送紙方向・y=テープ幅方向（label.widthMm が券面の高さ・§4.2）
 * mm→printer 単位の換算（dpi）は P4 では行わず・P5 の実機校正で確定（§4.2・§7）。
 *
 * 未知の field は空欄（印刷全体を落とさない・§4.2）。長い文字は ellipsis 切り詰め
 * （用紙長さはデザインごとに固定・§4.2）。
 */

export const MARGIN_MM = 2; // DESIGNER の MARGIN_MM と同値
const CELL_MM = 2;          // ASCII 検証用の 1 マス ≈ 2mm（概算）

/** 全角（CJK/かな/全角記号・ハングル）判定。宽度は fontMm 相当・半角は 0.55 倍（approximate） */
const FULLWIDTH_RE = /[\u1100-\u11FF\u2E80-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\uAC00-\uD7AF]/;

function charWidthMm(ch, fontMm) {
  return FULLWIDTH_RE.test(ch) ? fontMm : fontMm * 0.55;
}

/** テキストの推定幅（mm）。printer 組込 font の実幅は P5 で校正（here は近似） */
export function measureTextMm(text, fontMm) {
  let w = 0;
  for (const ch of String(text)) w += charWidthMm(ch, fontMm);
  return w;
}

/** 表示幅（ASCII マス数・CJK=2）。renderAscii の整列に使う */
function dispWidth(s) {
  let w = 0;
  for (const ch of String(s)) w += FULLWIDTH_RE.test(ch) ? 2 : 1;
  return w;
}

/** 行のフォントサイズ（mm）— DESIGNER fontSizeMm のミラー */
export function fontSizeMm(row, design) {
  const f = design.fontSizesMm ?? {};
  const name = row.style?.size;
  return (name && f[name]) ? f[name] : (f["base"] ?? Object.values(f)[0] ?? 6);
}

/** 行の高さ（mm）— DESIGNER rowHeightMm のミラー（fs*1.5+1） */
export function rowHeightMm(row, design) {
  return fontSizeMm(row, design) * 1.5 + 1;
}

/** format: 日時トークン置換（YYYY/MM/DD/HH/hh/mm/ss）。日時風（YYYY-MM-DD 始まり）だけ変換
 *  — DESIGNER applyFormat のミラー（実適用は本レンダラー・プレビューは参照実装） */
export function applyFormat(val, fmt) {
  if (!fmt) return val;
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2})?/.test(String(val))) return val;
  const d = new Date(val);
  if (isNaN(d.getTime())) return val;
  const p2 = (n) => (n < 10 ? "0" : "") + n;
  return String(fmt).replace(/YYYY|MM|DD|HH|hh|mm|ss/g, (tok) => {
    if (tok === "YYYY") return String(d.getFullYear());
    if (tok === "MM") return p2(d.getMonth() + 1);
    if (tok === "DD") return p2(d.getDate());
    if (tok === "HH" || tok === "hh") return p2(d.getHours());
    if (tok === "mm") return p2(d.getMinutes());
    return p2(d.getSeconds());
  });
}

/** 行の表示文本（prefix＋field/text 値 → format）。未知 field は空欄（§4.2） */
export function rowText(row, fields) {
  const base = row.field !== undefined ? String(fields?.[row.field] ?? "") : String(row.text ?? "");
  return applyFormat((row.prefix ?? "") + base, row.format);
}

/** 幅超過を ellipsis 切り詰め（用紙長さはデザイン側で凍結・§4.2）。
 *  切り詰め时需は … の幅を確保してから本文を詰め、… を必ず付ける（省略の可視化） */
export function truncateMm(text, fontMm, maxMm) {
  if (maxMm <= 0) return "";
  const chars = [...String(text)];
  const ellW = charWidthMm("…", fontMm);
  let out = "";
  let w = 0;
  const reserve = chars.reduce((acc, ch) => acc + charWidthMm(ch, fontMm), 0) > maxMm ? ellW : 0;
  for (const ch of chars) {
    const cw = charWidthMm(ch, fontMm);
    if (w + cw + reserve > maxMm) break;
    out += ch;
    w += cw;
  }
  return reserve > 0 ? out + "…" : out;
}

/** デザインの既定補完（未設定項目は RUNNER 既定値）。保存済みデザインは常に完整なため
 *  実質は defensive（欠損項目で印刷を落とさないため・§4.2 の方針に同じ発想） */
export function normalizeDesign(design) {
  const d = design ?? {};
  return {
    id: d.id ?? "__default",
    name: d.name ?? "RUNNER 既定",
    label: {
      continuous: d.label?.continuous ?? true,
      autoCut: d.label?.autoCut ?? true,
      widthMm: d.label?.widthMm ?? 62,
    },
    orientation: d.orientation === "landscape" ? "landscape" : "portrait",
    fontSizesMm: d.fontSizesMm ?? { large: 9, base: 6, small: 5 },
    rows: Array.isArray(d.rows) ? d.rows : [],
    graphics: Array.isArray(d.graphics) ? d.graphics : [],
  };
}

/**
 * print_design 未設定時の RUNNER 既定デザイン（設計ドキュメント §4.2 の例に倣う）。
 * HUB が design を同梱しない場合（mapping printDesign 未設定・非発見フォールバック）に使用。
 */
export const DEFAULT_DESIGN = {
  id: "__runner-default",
  name: "RUNNER 既定",
  label: { continuous: true, autoCut: true, widthMm: 62 },
  orientation: "portrait",
  fontSizesMm: { large: 9, base: 6, small: 5 },
  rows: [
    { field: "よみがな", style: { size: "large", bold: true }, xMm: 2, yMm: 2, wMode: "roll", align: "left" },
    { field: "カテゴリ", xMm: 2, yMm: 18, wMode: "roll" },
    { prefix: "受付 ", field: "受付番号", xMm: 2, yMm: 28, wMode: "roll" },
    { field: "到着時刻", format: "hh:mm", xMm: 2, yMm: 38, wMode: "roll" },
  ],
};

/**
 * デザイン＋fields → LabelJob（命令列＋券面寸法）。
 * commands はデザイン mm 空間（x=横・y=縦）。テープ軸写像は orientation が示す
 * （portrait: x=テープ幅・y=送紙 / landscape: x=送紙・y=テープ幅・P5 が実装）。
 * @returns {{ designName: string, orientation: "portrait"|"landscape",
 *            tapeWidthMm: number, lengthMm: number, autoCut: boolean,
 *            commands: Array<object> }}
 */
export function renderLabel(design, fields) {
  // design 未供給（null/undefined）は RUNNER 既定で描く（呼び出し側の ?? と二重にはならない）
  const d = normalizeDesign(design ?? DEFAULT_DESIGN);
  const tapeWidthMm = d.label.widthMm;
  const commands = [];
  let maxRight = 0;
  let maxBottom = 0;
  let flowY = MARGIN_MM; // 位置未設定（旧flow デザイン）は縦積け（§4.2 移行方針）

  for (const r of d.rows) {
    const fontMm = fontSizeMm(r, d);
    const text = rowText(r, fields ?? {});
    const h = rowHeightMm(r, d);
    const placed = typeof r.xMm === "number" && typeof r.yMm === "number";
    const x = placed ? r.xMm : 0;
    const y = placed ? r.yMm : flowY;
    if (!placed) flowY += h;
    const wm = r.wMode || "roll";
    const textW = measureTextMm(text, fontMm);
    const boxWidthMm = wm === "fit" ? textW : (wm === "mm" ? (r.wMm ?? 0) : tapeWidthMm);
    const shown = wm === "fit" ? text : truncateMm(text, fontMm, boxWidthMm);
    // align のオフセットは命令列には持たせず描画側（renderAscii・P5）が計算する
    commands.push({
      kind: "text",
      xMm: x,
      yMm: y,
      fontMm,
      bold: !!r.style?.bold,
      italic: !!r.style?.italic,
      underline: !!r.style?.underline,
      align: r.align || "left",
      boxWidthMm,
      text: shown,
    });
    // extents — DESIGNER drawBoxesAt のミラー（fit は実テキスト幅）
    const w = wm === "fit" ? textW : boxWidthMm;
    maxRight = Math.max(maxRight, x + w);
    maxBottom = Math.max(maxBottom, y + h);
  }

  for (const g of d.graphics ?? []) {
    const th = g.thicknessMm ?? 0.4; // 既定 ~0.4（GraphicElement 注釈どおり）
    const x = g.xMm ?? 0;
    const y = g.yMm ?? 0;
    if (g.kind === "line") {
      commands.push({ kind: "line", xMm: x, yMm: y, lengthMm: g.widthMm ?? 0, thicknessMm: th });
      maxRight = Math.max(maxRight, x + (g.widthMm ?? 0));
      maxBottom = Math.max(maxBottom, y + th);
    } else {
      commands.push({
        kind: "box",
        xMm: x,
        yMm: y,
        widthMm: g.widthMm ?? 0,
        heightMm: g.heightMm ?? 0,
        thicknessMm: th,
        cornerRadiusMm: g.cornerRadiusMm ?? 0,
      });
      maxRight = Math.max(maxRight, x + (g.widthMm ?? 0));
      maxBottom = Math.max(maxBottom, y + (g.heightMm ?? 0));
    }
  }

  // 券面の送り方向の長さ — DESIGNER: landscape は maxRight+pad・portrait は maxBottom+pad
  const lengthMm = (d.orientation === "landscape" ? maxRight : maxBottom) + MARGIN_MM;
  return {
    designName: d.name,
    orientation: d.orientation,
    tapeWidthMm,
    lengthMm: Math.round(lengthMm * 10) / 10,
    autoCut: !!d.label.autoCut,
    commands,
  };
}

/** align を反映した開始 x（mm）— 描画側（renderAscii・P5）共通の計算 */
function alignX(cmd) {
  const w = measureTextMm(cmd.text, cmd.fontMm);
  if (cmd.align === "center") return cmd.xMm + Math.max(0, (cmd.boxWidthMm - w) / 2);
  if (cmd.align === "right") return cmd.xMm + Math.max(0, cmd.boxWidthMm - w);
  return cmd.xMm;
}

/**
 * ASCII 検証描画（mock 出力・テスト用）。1 マス ≈ CELL_MM mm・表示幅（CJK=2マス）で整列。
 * 目的は内容と位置の概観確認（実 printer 出力の代替ではない・実写像は P5）。
 * @returns {string} 複数行の文字列
 */
export function renderAscii(label) {
  const landscape = label.orientation === "landscape";
  const wMm = landscape ? label.lengthMm : label.tapeWidthMm;  // 画面横
  const hMm = landscape ? label.tapeWidthMm : label.lengthMm;  // 画面縦
  const cols = Math.max(1, Math.ceil(wMm / CELL_MM));
  const rowsN = Math.max(1, Math.ceil(hMm / CELL_MM));
  const grid = Array.from({ length: rowsN }, () => "");

  const padTo = (rowIdx, targetColCells) => {
    const cur = dispWidth(grid[rowIdx]);
    if (cur < targetColCells) grid[rowIdx] += " ".repeat(Math.min(targetColCells - cur, 400));
  };
  const putClipped = (rowIdx, text) => {
    // 行末で切り詰め（表示幅ベース）
    let out = "";
    let w = 0;
    for (const ch of text) {
      const cw = FULLWIDTH_RE.test(ch) ? 2 : 1;
      if (w + cw > cols) break;
      out += ch;
      w += cw;
    }
    grid[rowIdx] += out;
  };

  for (const cmd of label.commands) {
    if (cmd.kind === "text") {
      const x = alignX(cmd);
      const row = Math.round(cmd.yMm / CELL_MM);
      const col = Math.round(x / CELL_MM);
      if (row < 0 || row >= rowsN) continue;
      padTo(row, col);
      putClipped(row, cmd.text);
    } else if (cmd.kind === "line") {
      const row = Math.round(cmd.yMm / CELL_MM);
      const col = Math.round(cmd.xMm / CELL_MM);
      const lenCells = Math.max(1, Math.round(cmd.lengthMm / CELL_MM));
      if (row < 0 || row >= rowsN) continue;
      padTo(row, col);
      grid[row] += "─".repeat(Math.min(lenCells, cols));
    } else if (cmd.kind === "box") {
      const topRow = Math.round(cmd.yMm / CELL_MM);
      const botRow = Math.round((cmd.yMm + cmd.heightMm) / CELL_MM);
      const leftCol = Math.round(cmd.xMm / CELL_MM);
      const rightCol = Math.round((cmd.xMm + cmd.widthMm) / CELL_MM);
      const rounded = (cmd.cornerRadiusMm ?? 0) > 0;
      const tl = rounded ? "╭" : "┌", tr = rounded ? "╮" : "┐", bl = rounded ? "╰" : "└", br = rounded ? "╯" : "┘";
      const innerCells = Math.max(1, rightCol - leftCol - 1);
      const dashes = "─".repeat(innerCells);
      if (topRow >= 0 && topRow < rowsN) {
        padTo(topRow, leftCol);
        grid[topRow] += tl + dashes + tr;
      }
      if (botRow >= 0 && botRow < rowsN && botRow !== topRow) {
        padTo(botRow, leftCol);
        grid[botRow] += bl + dashes + br;
      }
      for (let r = topRow + 1; r < botRow && r < rowsN; r++) {
        if (r < 0) continue;
        padTo(r, leftCol);
        // 中央は space（右縁の │ は putClipped の切り詰め範囲外なら書かない）
        const cur = dispWidth(grid[r]);
        const target = Math.min(rightCol, cols);
        if (cur < target) grid[r] += " ".repeat(Math.min(target - cur, 400));
        if (dispWidth(grid[r]) < cols - 1) grid[r] += "│";
      }
    }
  }
  return grid.join("\n");
}