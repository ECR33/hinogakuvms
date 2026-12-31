<script setup lang="ts">
// DESIGNER 券面デザイン（Nuxt ネイティブページ・2026-12-28）
// hub/src/designer-ui.ts の移植（幾何セマンティクスはミラー・§4.2 の TicketDesign 形式）。
//
// レイアウト（hub と同一・2カラム）:
//   header（id/name＋保存＋テスト印刷）／デザインバー
//   ＋2カラム: 左＝キャンバス（券面プレビュー＋ドラッグ配置）／右＝aside（ラベル設定＋
//   文字サイズ＋ボックスリスト＋詳細パネル＋グラフィック＋テスト印刷）。狭い画面では縦積み。
//
// 認証（役員）と membership は auth.global.ts ミドルウェア＋レイアウトが担保するため、
// ページ内の認証 UI（トークン入力／Google ボタン／役員バー）は持たない（2f23ee9 の設計）。
// 状態メッセージは共有トースト（useToast・success 4s／error 7s・レイアウト非干渉）。
//
// 自由配置: 各行（項目）は券面上のテキストボックス。左上位置(xMm,yMm)・幅モード
// （fit=コンテンツに同期 / mm=指定 / roll=ロール紙幅）・寄せ（left/center/right）を
// キャンバス上でドラッグ＋グリッド吸着で配置する。旧デザイン（位置なし）は読込時に
// 縦積み position へ自動移行する。
// 印刷方向: portrait=縦（テープ幅 widthMm が券面の幅）／landscape=横長（widthMm が
// 券面の高さ・§4.2）。実プリンタへの写像（命令列の向き・カット位置）は P4 で確定済み。
// 券面項目の供給源: ① MAPPER で割当たった項目（printColumns） ② システム項目
// （窓口・到着時刻・印刷時刻・イベント名/コード）。行の追加/削除で ON/OFF。

interface DesignStyle { size?: string; bold?: boolean; italic?: boolean; underline?: boolean }
interface DesignRow {
  field?: string
  text?: string
  prefix?: string
  format?: string
  style?: DesignStyle
  xMm?: number
  yMm?: number
  wMode?: "fit" | "mm" | "roll"
  wMm?: number
  align?: "left" | "center" | "right"
}
interface GraphicElement {
  kind: "line" | "box"
  xMm: number
  yMm: number
  widthMm: number
  heightMm?: number
  thicknessMm?: number
  cornerRadiusMm?: number
}
interface TicketDesign {
  id: string
  name: string
  label: { continuous: boolean; autoCut: boolean; widthMm: number }
  orientation?: "portrait" | "landscape"
  fontSizesMm: Record<string, number>
  rows: DesignRow[]
  graphics?: GraphicElement[]
  gridMm?: number
}
interface CatalogEntry { eventCode: string; title: string; spreadsheetId: string }

// エディタ内部の行（hub の newRow 形・source で field/text を切り替える）
interface EditorRow {
  source: "field" | "text"
  field: string
  text: string
  prefix: string
  size: string
  bold: boolean
  italic: boolean
  underline: boolean
  format: string
  xMm: number
  yMm: number
  wMode: string
  wMm?: number
  align: string
}
interface EditorGraphic {
  kind: "line" | "box"
  xMm: number
  yMm: number
  widthMm: number
  heightMm?: number
  thicknessMm: number
  cornerRadiusMm: number
}

const toast = useToast()

// ---- 定数（hub と同一値） ----
const PX_PORTRAIT = 8
const PX_LANDSCAPE = 4
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3]
const MARGIN_MM = 2
const HIST_MAX = 50
// システム項目（field キー補完・catalog 由来含む）
const SYSTEM_KEYS = ["よみがな", "カテゴリ", "受付番号", "窓口", "到着時刻", "印刷時刻", "イベント名", "イベントコード"]
// 到着時刻/印刷時刻はサーバーが ISO で送るためサンプルも ISO（format の実効確認用）
const SAMPLE: Record<string, string> = {
  よみがな: "ひらがなてすと",
  カテゴリ: "地域",
  受付番号: "001",
  窓口: "W-1",
  到着時刻: new Date().toISOString(),
  印刷時刻: new Date().toISOString(),
}

// ---- エディタ状態 ----
const designs = ref<TicketDesign[]>([])
const selectedDesignId = ref("")
const designId = ref("")
const designName = ref("")
const labelWidth = ref<number | string>(62)
const continuous = ref(true)
const autoCut = ref(true)
const orientation = ref<"portrait" | "landscape">("portrait")
const sizes = ref<{ name: string; mm: number }[]>([
  { name: "large", mm: 9 }, { name: "base", mm: 6 }, { name: "small", mm: 5 },
])
const sizePanelOpen = ref(false) // 既定は閉・概要のみ表示（2026-12-27 の折叠規約）
// ヘルプ（2026-12-30・コンテンツ集中・他ページと同じ流儀）: ヘッダーの保管ノートを ? で開閉。
const helpOpen = ref(false)
const rows = ref<EditorRow[]>([])
const graphics = ref<EditorGraphic[]>([])
const selectedIdx = ref<number | null>(null)
const selectedGIdx = ref<number | null>(null)
const gridSnap = ref(true)
const gridStep = ref(5)
const zoomIdx = ref(3)
const fitWidth = ref(false)
const canvasVisible = ref(false)
const selInfo = ref("")

// ---- テスト印刷・field キー ----
const catalogEvents = ref<CatalogEntry[]>([])
const selectedEvent = ref("")
const mapCols = ref<string[]>([])
const fieldKeys = computed(() => {
  const all = [...SYSTEM_KEYS]
  mapCols.value.forEach((c) => { if (!all.includes(c)) all.push(c) })
  return all
})

// ---- USelect 用の items（2026-12-31・Nuxt UI ネイティブ化: ライブラリ prop 用の tiny computed のみ） ----
// デザイン一覧・イベント一覧・グリッド幅・印刷方向。値は従来 select と同一（label/value）。
const designItems = computed(() => designs.value.map((d) => ({ label: d.id, value: d.id })))
const eventItems = computed(() => catalogEvents.value.map((e) => ({ label: e.eventCode, value: e.eventCode })))
const gridStepItems = [
  { label: "1", value: 1 },
  { label: "2", value: 2 },
  { label: "5", value: 5 },
  { label: "10", value: 10 },
]
// orientation は "portrait" | "landscape" 固定のため value をリテラル型にする（v-model の型整合用）
const orientationItems = [
  { label: "縦（portrait）", value: "portrait" as const },
  { label: "横長（landscape）", value: "landscape" as const },
]

// ---- 処理中フラグ（スピナー＋disabled・多重クリック防止） ----
const busySave = ref(false)
const busyTest = ref(false)
const busyDelete = ref(false)

// ---- 元に戻す／やり直し（Ctrl+Z 系・hub ミラー） ----
// スナップショット＝rows＋graphics＋gridMm。履歴の取り方: ドラッグ開始時（pendingSnap・
// 移動があったときのみ push）／内容入力の 1 keystroke／graphic 詳細入力／行・graphic の
// 追加削除／グリッド幅変更。読み込み・新規では履歴クリア（新しい基準）。
const undoStack = ref<string[]>([])
const redoStack = ref<string[]>([])
let pendingSnap: string | null = null

function snapDesign(): string {
  return JSON.stringify({ rows: rows.value, graphics: graphics.value, gridMm: gridStep.value })
}
function pushUndo(s: string) {
  undoStack.value.push(s)
  if (undoStack.value.length > HIST_MAX) undoStack.value.shift()
  redoStack.value.length = 0
}
function setGridStep(v: number | undefined) {
  // gridStep は 1/2/5/10 のみ。それ以外の値（旧データ等）は 5 へフォールバック
  const sv = String(v ?? "")
  gridStep.value = ["1", "2", "5", "10"].includes(sv) ? Number(sv) : 5
}
function restoreSnap(s: string) {
  const o = JSON.parse(s)
  rows.value = o.rows
  graphics.value = o.graphics
  setGridStep(o.gridMm)
  // 復元後に選択 index が範囲外にならないよう安全側へ
  if (selectedIdx.value !== null && selectedIdx.value >= rows.value.length) selectedIdx.value = null
  if (selectedGIdx.value !== null && selectedGIdx.value >= graphics.value.length) selectedGIdx.value = null
  syncPanels()
}
function doUndo() {
  if (!undoStack.value.length) { toast.add({ title: "元に戻せる操作がありません", color: 'error', duration: 7000 }); return }
  redoStack.value.push(snapDesign())
  restoreSnap(undoStack.value.pop()!)
  toast.add({ title: "1 操作元に戻しました（Ctrl+Shift+Z でやり直し可）", color: 'success', duration: 4000 })
}
function doRedo() {
  if (!redoStack.value.length) { toast.add({ title: "やり直せる操作がありません", color: 'error', duration: 7000 }); return }
  undoStack.value.push(snapDesign())
  restoreSnap(redoStack.value.pop()!)
  toast.add({ title: "1 操作やり直しました", color: 'success', duration: 4000 })
}
function onKeydown(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey)) return
  const k = (e.key || "").toLowerCase()
  if (k === "z" && !e.shiftKey) { e.preventDefault(); doUndo() }
  else if (k === "z" && e.shiftKey) { e.preventDefault(); doRedo() }
  else if (k === "y") { e.preventDefault(); doRedo() }
}

// ---- 幾何ヘルパー（DESIGNER プレビュー＝hub のミラー・P4 レンダラーと同じ式） ----
function fontSizeMm(r: EditorRow): number {
  const f: Record<string, number> = {}
  sizes.value.forEach((s) => { f[s.name] = s.mm })
  const n = r.size && f[r.size] ? f[r.size] : (f["base"] ?? Object.values(f)[0] ?? 6)
  return n
}
function rowHeightMm(r: EditorRow): number {
  return fontSizeMm(r) * 1.5 + 1
}
// format: 日時トークン置換（YYYY/MM/DD/HH/hh/mm/ss）。日時風（YYYY-MM-DD 始まり）だけ変換
function applyFormat(val: string, fmt: string | undefined): string {
  if (!fmt) return val
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2})?/.test(String(val))) return val
  const d = new Date(val)
  if (isNaN(d.getTime())) return val
  const p2 = (n: number) => (n < 10 ? "0" : "") + n
  return String(fmt).replace(/YYYY|MM|DD|HH|hh|mm|ss/g, (tok) => {
    if (tok === "YYYY") return String(d.getFullYear())
    if (tok === "MM") return p2(d.getMonth() + 1)
    if (tok === "DD") return p2(d.getDate())
    if (tok === "HH" || tok === "hh") return p2(d.getHours())
    if (tok === "mm") return p2(d.getMinutes())
    return p2(d.getSeconds())
  })
}
function rowText(r: EditorRow): string {
  let txt = r.prefix ?? ""
  if (r.source === "field") txt += SAMPLE[r.field] !== undefined ? SAMPLE[r.field] : "(" + (r.field || "field") + ")"
  else txt += r.text ?? ""
  return applyFormat(txt, r.format)
}
function rowPreview(r: EditorRow): string {
  const t = r.source === "field" ? ((r.prefix ?? "") + (r.field || "(field)")) : (r.text || "(text)")
  return t.length > 18 ? t.slice(0, 18) + "…" : t
}
function graphicSummary(g: EditorGraphic): string {
  return (g.kind === "line" ? "線" : "枠") + " x" + g.xMm + " y" + g.yMm + " " +
    (g.kind === "line" ? "長さ" : "幅") + g.widthMm +
    (g.kind === "box" ? " 高さ" + g.heightMm : "") +
    (g.cornerRadiusMm ? " 角丸" + g.cornerRadiusMm : "")
}
function newRow(): EditorRow {
  return { source: "field", field: "", text: "", prefix: "", size: "", bold: false, italic: false, underline: false, format: "", xMm: 0, yMm: 0, wMode: "roll", align: "left" }
}
function nextFreeY(): number {
  let m = 0
  rows.value.forEach((r) => { m = Math.max(m, (r.yMm ?? 0) + rowHeightMm(r)) })
  return Math.round(m * 10) / 10
}
// fit ボックスの初期幅近似（DOM 実測前の初回パス用・CJK=fontMm/半角=0.55 倍・P4 レンダラーと同じ式）。
// 描画後は onUpdated の DOM 実測（offsetWidth/scale）で置き換わる（hub の drawBoxesAt 実測ミラー）。
const FULLWIDTH_RE = /[\u1100-\u11FF\u2E80-\u303F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\uAC00-\uD7AF]/
function approxTextWidthMm(text: string, fontMm: number): number {
  let w = 0
  for (const ch of text) w += FULLWIDTH_RE.test(ch) ? fontMm : fontMm * 0.55
  return w
}

// ---- キャンバス状態（表示倍率・fit・実測値） ----
// ドラッグ中はスケールを凍結する（hub: currentScale は drag 中に再計算されない）。
let frozenScale: number | null = null
// dragEpoch: ドラッグ開始/終了で +1 → canvasScale の依存アンカーとして強制再評価させる
const dragEpoch = ref(0)
// fit ボックスの DOM 実測幅（mm・index キー）。wrapWidth: ticketWrap の clientWidth
const fitWidths = ref<Record<number, number>>({})
const wrapWidth = ref(0)
const ticketEl = ref<HTMLElement | null>(null)
const ticketWrapEl = ref<HTMLElement | null>(null)
const detailEl = ref<HTMLElement | null>(null)
const graphicDetailEl = ref<HTMLElement | null>(null)

const geoLabelW = computed(() => Number(labelWidth.value) || 62) // 幾何用（hub renderCanvas: ||62）
const maxBottom = computed(() => {
  let b = 0
  rows.value.forEach((r) => { b = Math.max(b, (r.yMm ?? 0) + rowHeightMm(r)) })
  graphics.value.forEach((g) => {
    const th = g.thicknessMm ?? 0.4
    b = Math.max(b, g.kind === "box" ? (g.yMm ?? 0) + (g.heightMm ?? 0) : (g.yMm ?? 0) + th)
  })
  return b
})
const maxRight = computed(() => {
  let r = 0
  rows.value.forEach((row, i) => {
    const wm = row.wMode || "roll"
    const w = wm === "fit" ? (fitWidths.value[i] ?? approxTextWidthMm(rowText(row), fontSizeMm(row)))
      : wm === "mm" ? (row.wMm ?? 0)
      : geoLabelW.value
    r = Math.max(r, (row.xMm ?? 0) + w)
  })
  graphics.value.forEach((g) => { r = Math.max(r, (g.xMm ?? 0) + (g.widthMm ?? 0)) })
  return r
})
const canvasScale = computed(() => {
  // dragEpoch を参照＝ドラッグ開始/終了の強制再評価アンカー（値は 0 以上・分岐は到達しない）
  const anchor = dragEpoch.value
  if (anchor < 0) return 1 // unreachable（依存アンカー）
  const base = orientation.value === "landscape" ? PX_LANDSCAPE : PX_PORTRAIT
  const zoomScale = base * ZOOM_STEPS[zoomIdx.value]
  if (frozenScale !== null) return frozenScale
  if (!fitWidth.value) return zoomScale
  // hub renderCanvas: ticketWmm = landscape ? maxRight+MARGIN : widthMm → scale = clamp(avail/tw, 1, base*4)
  const tw = orientation.value === "landscape" ? maxRight.value + MARGIN_MM : geoLabelW.value
  if (tw <= 0) return zoomScale
  const avail = Math.max(120, wrapWidth.value - 10)
  return Math.min(Math.max(avail / tw, 1), base * 4)
})
const zoomLabel = computed(() => {
  const base = orientation.value === "landscape" ? PX_LANDSCAPE : PX_PORTRAIT
  return `${Math.round((canvasScale.value / base) * 100)}%`
})
const ticketStyle = computed(() => {
  const scale = canvasScale.value
  const lw = geoLabelW.value
  const isLand = orientation.value === "landscape"
  const wMm = isLand ? maxRight.value + MARGIN_MM : lw
  const hMm = isLand ? lw : maxBottom.value + MARGIN_MM
  const gpx = gridStep.value * scale
  return {
    width: `${wMm * scale}px`,
    height: `${hMm * scale}px`,
    backgroundImage:
      `repeating-linear-gradient(90deg,#ececec 0 1px,transparent 1px ${gpx}px),` +
      `repeating-linear-gradient(0deg,#ececec 0 1px,transparent 1px ${gpx}px)`,
  }
})
const totalHText = computed(() => {
  const pad = MARGIN_MM
  const r1 = (n: number) => Math.round(n * 10) / 10
  if (orientation.value === "landscape") {
    return `1枚あたり: 横 約 ${r1(maxRight.value + pad)} mm × 縦（テープ幅）${geoLabelW.value} mm（approximate）`
  }
  return `1枚あたり高さ: 約 ${r1(maxBottom.value + pad)} mm（余白含む・approximate）`
})
const sizeSummaryText = computed(() =>
  sizes.value.map((s) => `${s.name} ${s.mm}mm`).join(" ・ "),
)

// ボックス/Graphic のスタイル（hub drawBoxesAt のミラー・scale 倍）
function boxStyle(r: EditorRow) {
  const scale = canvasScale.value
  const h = rowHeightMm(r) * scale
  const fs = fontSizeMm(r) * scale
  const wm = r.wMode || "roll"
  const w = wm === "fit" ? undefined
    : wm === "mm" ? (r.wMm ?? 0) * scale
    : geoLabelW.value * scale
  return {
    left: `${(r.xMm ?? 0) * scale}px`,
    top: `${(r.yMm ?? 0) * scale}px`,
    height: `${h}px`,
    lineHeight: `${h}px`,
    fontSize: `${fs}px`,
    fontWeight: r.bold ? "bold" : "normal",
    fontStyle: r.italic ? "italic" : "normal",
    textDecoration: r.underline ? "underline" : "none",
    textAlign: (r.align || "left") as "left" | "center" | "right",
    width: w === undefined ? undefined : `${w}px`,
  }
}
function graphicStyle(g: EditorGraphic) {
  const scale = canvasScale.value
  const th = g.thicknessMm ?? 0.4
  const base = { left: `${(g.xMm ?? 0) * scale}px`, top: `${(g.yMm ?? 0) * scale}px` }
  if (g.kind === "line") {
    return { ...base, width: `${(g.widthMm ?? 0) * scale}px`, height: `${Math.max(1, th * scale)}px`, background: "#222" }
  }
  return {
    ...base,
    width: `${(g.widthMm ?? 0) * scale}px`,
    height: `${(g.heightMm ?? 0) * scale}px`,
    border: `${Math.max(1, th * scale)}px solid #222`,
    borderRadius: `${(g.cornerRadiusMm ?? 0) * scale}px`,
  }
}

// ---- 詳細パネルの値書込（非制御入力への反映・hub renderDetailPanel のミラー） ----
// テキスト/数値入力は caret ジャンプ（小数入力・末尾空白）を避けるため非制御＋
// 選択切替・ドラッグ終了・Undo/Redo・読込のタイミングでのみ値を書く。
function syncPanels() {
  nextTick(() => {
    const r = selRow.value
    const p = detailEl.value
    if (p && r) {
      const set = (key: string, v: string | number | undefined) => {
        const el = p.querySelector<HTMLInputElement>(`[data-in="${key}"]`)
        if (el) el.value = String(v ?? "")
      }
      set("field", r.field)
      set("text", r.text)
      set("prefix", r.prefix)
      set("format", r.format)
      set("x", r.xMm)
      set("y", r.yMm)
      set("wMm", r.wMode === "mm" ? r.wMm : undefined)
    }
    const g = selG.value
    const gp = graphicDetailEl.value
    if (gp && g) {
      const set = (key: string, v: string | number | undefined) => {
        const el = gp.querySelector<HTMLInputElement>(`[data-in="${key}"]`)
        if (el) el.value = String(v ?? "")
      }
      set("x", g.xMm)
      set("y", g.yMm)
      set("w", g.widthMm)
      set("h", g.heightMm)
      set("t", g.thicknessMm)
      set("r", g.cornerRadiusMm)
    }
  })
}

const selRow = computed(() =>
  selectedIdx.value !== null && selectedIdx.value < rows.value.length ? rows.value[selectedIdx.value] : null,
)
const selG = computed(() =>
  selectedGIdx.value !== null && selectedGIdx.value < graphics.value.length ? graphics.value[selectedGIdx.value] : null,
)
const isFieldSrc = computed(() => selRow.value?.source === "field")

// ---- 選択（行と graphic は排他・hub ミラー） ----
function selectRow(i: number) {
  selectedIdx.value = i
  selectedGIdx.value = null
  selInfo.value = `ボックス ${i + 1} を選択中`
  syncPanels()
}
function selectGraphic(i: number) {
  selectedIdx.value = null
  selectedGIdx.value = i
  syncPanels()
}

// ---- ドラッグ配置（重なり透過選択・hub の onDown/onMove/onUp ミラー） ----
interface DragState {
  idx?: number
  gIdx?: number
  mode?: "move" | "resize"
  x0: number; y0: number; w0: number; h0: number
  px0: number; py0: number
  moved: boolean
}
let drag: DragState | null = null
let lastHitCount = 0
let lastClickXY: { x: number; y: number } | null = null

function onDown(e: MouseEvent) {
  const target = e.target as HTMLElement
  // ハンドルクリック→その graphic のサイズ変更ドラッグ（ハンドルは箱の外にあるため幾何ヒットテストでは取れない）
  if (target.classList?.contains("ghandle")) {
    const gr0 = target.parentElement as HTMLElement
    const gi0 = parseInt(gr0?.dataset.gidx ?? "", 10)
    if (!isNaN(gi0) && gi0 >= 0 && gi0 < graphics.value.length) {
      selectGraphic(gi0)
      pendingSnap = snapDesign()
      const g0 = graphics.value[gi0]
      drag = { gIdx: gi0, mode: "resize", x0: g0.xMm, y0: g0.yMm, w0: g0.widthMm, h0: g0.heightMm ?? 0, px0: e.clientX, py0: e.clientY, moved: false }
      frozenScale = canvasScale.value
      dragEpoch.value++
      lastHitCount = 0
      lastClickXY = null
      e.preventDefault()
    }
    return
  }
  const ticket = ticketEl.value
  if (!ticket || !canvasVisible.value) return
  // 幾何ヒットテスト: クリック点を含む矩形の対象を全部集める。手前順＝DOM 逆順（graphic はテキストより後に追加され手前）
  const hits: HTMLElement[] = []
  const kids = Array.from(ticket.children)
  for (let i = kids.length - 1; i >= 0; i--) {
    const el = kids[i] as HTMLElement
    if (!el.classList.contains("tbox") && !el.classList.contains("tgraphic")) continue
    const b = el.getBoundingClientRect()
    // 線は薄いので上下 ±4px 広がりのヒット枠（掴みやすくするため・表示は変わらない）
    const pad = el.dataset.kind === "line" ? 4 : 0
    if (e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top - pad && e.clientY <= b.bottom + pad) hits.push(el)
  }
  if (hits.length === 0) {
    // 券面の空きエリアをクリック → 選択解除
    lastHitCount = 0
    lastClickXY = null
    const tw = ticketWrapEl.value
    if (tw && tw.contains(e.target) && (selectedIdx.value !== null || selectedGIdx.value !== null)) {
      selectedIdx.value = null
      selectedGIdx.value = null
      selInfo.value = ""
      syncPanels()
    }
    return
  }
  // 選択維持ドラッグ: 選択中対象の矩形の「少し外れ」クリック → 選択中をそのままドラッグ。
  // 同一点（±8px）再クリック＝レイヤー切替（透過）、少し外れ＝ドラッグ、それ以外＝手前を通常選択
  const same = lastClickXY !== null && Math.abs(e.clientX - lastClickXY.x) <= 8 && Math.abs(e.clientY - lastClickXY.y) <= 8
  let pick = hits[0]
  let selEl: HTMLElement | null = null
  for (const ce of kids) {
    if (selectedIdx.value !== null && ce.classList.contains("tbox") && parseInt(ce.dataset.idx ?? "", 10) === selectedIdx.value) { selEl = ce; break }
    if (selectedGIdx.value !== null && ce.classList.contains("tgraphic") && parseInt(ce.dataset.gidx ?? "", 10) === selectedGIdx.value) { selEl = ce; break }
  }
  if (same && hits.length > 1) {
    const at = hits.findIndex((h) =>
      (selectedIdx.value !== null && h.classList.contains("tbox") && parseInt(h.dataset.idx ?? "", 10) === selectedIdx.value) ||
      (selectedGIdx.value !== null && h.classList.contains("tgraphic") && parseInt(h.dataset.gidx ?? "", 10) === selectedGIdx.value),
    )
    if (at >= 0) pick = hits[(at + 1) % hits.length]
  } else if (selEl && !same) {
    const sb = selEl.getBoundingClientRect()
    const sp = selEl.dataset.kind === "line" ? 4 : 0
    if (e.clientX >= sb.left - sp && e.clientX <= sb.right + sp && e.clientY >= sb.top - sp && e.clientY <= sb.bottom + sp) pick = selEl
  }
  lastHitCount = hits.length
  const isBox = pick.classList.contains("tbox")
  const label = isBox ? `ボックス ${parseInt(pick.dataset.idx ?? "", 10) + 1}` : `Graphic #${parseInt(pick.dataset.gidx ?? "", 10) + 1}`
  // ドラッグ開始前の状態を控える（onUp で移動があったときのみ履歴へ push）
  pendingSnap = snapDesign()
  frozenScale = canvasScale.value
  dragEpoch.value++
  if (isBox) {
    const idx = parseInt(pick.dataset.idx ?? "", 10)
    selectRow(idx)
    const r = rows.value[idx]
    drag = { idx, x0: r.xMm, y0: r.yMm, w0: 0, h0: 0, px0: e.clientX, py0: e.clientY, moved: false }
  } else {
    const gi = parseInt(pick.dataset.gidx ?? "", 10)
    selectGraphic(gi)
    const g = graphics.value[gi]
    drag = { gIdx: gi, mode: "move", x0: g.xMm, y0: g.yMm, w0: g.widthMm, h0: g.heightMm ?? 0, px0: e.clientX, py0: e.clientY, moved: false }
  }
  // 重なりヒント: 「同一点の再クリックで奥を選択できる」と気づくようメッセージ先頭に添える
  selInfo.value = (hits.length > 1 ? `（${hits.length}対象重なり・同一点再クリックで奥へ）` : "") + `${label} を選択中`
  lastClickXY = { x: e.clientX, y: e.clientY }
  e.preventDefault()
}

function onMove(e: MouseEvent) {
  if (!drag) return
  drag.moved = true
  const scale = canvasScale.value // drag 中は frozenScale（hub: currentScale 固定ミラー）
  const snap = gridSnap.value
  const step = gridStep.value
  if (drag.gIdx !== undefined) {
    const g = graphics.value[drag.gIdx]
    const dx = (e.clientX - drag.px0) / scale
    const dy = (e.clientY - drag.py0) / scale
    if ((drag.mode ?? "move") === "move") {
      let gx = drag.x0 + dx
      let gy = drag.y0 + dy
      if (snap) { gx = Math.round(gx / step) * step; gy = Math.round(gy / step) * step }
      gx = Math.max(0, Math.round(gx * 10) / 10)
      gy = Math.max(0, Math.round(gy * 10) / 10)
      g.xMm = gx
      g.yMm = gy
      selInfo.value = ` graphic #${drag.gIdx + 1}: x ${gx} / y ${gy} mm`
    } else {
      let nw = drag.w0 + dx
      let nh = g.kind === "box" ? drag.h0 + dy : drag.h0
      if (snap) { nw = Math.round(nw / step) * step; if (g.kind === "box") nh = Math.round(nh / step) * step }
      nw = Math.max(1, Math.round(nw * 10) / 10)
      if (g.kind === "box") { nh = Math.max(1, Math.round(nh * 10) / 10); g.heightMm = nh }
      g.widthMm = nw
      selInfo.value = ` graphic #${drag.gIdx + 1}: width ${nw}${g.kind === "box" ? ` × height ${nh}` : ""} mm`
    }
    return
  }
  let nx = drag.x0 + (e.clientX - drag.px0) / scale
  let ny = drag.y0 + (e.clientY - drag.py0) / scale
  if (snap) { nx = Math.round(nx / step) * step; ny = Math.round(ny / step) * step }
  nx = Math.max(0, Math.round(nx * 10) / 10)
  ny = Math.max(0, Math.round(ny * 10) / 10)
  const r = rows.value[drag.idx!]
  r.xMm = nx
  r.yMm = ny
  selInfo.value = `ボックス ${drag.idx! + 1}: x ${nx} / y ${ny} mm`
}

function onUp() {
  if (!drag) return
  const isG = drag.gIdx !== undefined
  const idx = isG ? drag.gIdx! : drag.idx!
  const moved = drag.moved
  if (moved && pendingSnap) pushUndo(pendingSnap)
  pendingSnap = null
  drag = null
  frozenScale = null
  dragEpoch.value++ // スケール凍結解除 → 強制再評価
  selInfo.value = ((!moved && lastHitCount > 1) ? `（${lastHitCount}対象重なり・同一点再クリックで奥へ）` : "") +
    (isG ? `Graphic #${idx + 1} を選択中` : `ボックス ${idx + 1} を選択中`)
  syncPanels() // graphic 詳細（幅・高さの入力欄）へ反映
}

function onResize() {
  const tw = ticketWrapEl.value
  if (tw) wrapWidth.value = tw.clientWidth
  autoFitCheck()
}
// 画面が狭い（券面が利用幅に収まらない）とき自動で fit を ON（hub autoFitCheck ミラー・ON のみ）
function autoFitCheck(): boolean {
  if (fitWidth.value) return false
  const tw = ticketWrapEl.value
  const tk = ticketEl.value
  if (!tw || !tk) return false
  if (tw.clientWidth > 0 && tk.offsetWidth > tw.clientWidth + 1) { fitWidth.value = true; return true }
  return false
}

// ---- fit ボックスの DOM 実測（hub drawBoxesAt の offsetWidth/scale 実測ミラー） ----
onUpdated(() => {
  if (!canvasVisible.value) return
  const tw = ticketWrapEl.value
  const tk = ticketEl.value
  if (!tw || !tk) return
  wrapWidth.value = tw.clientWidth
  const scale = canvasScale.value
  if (scale <= 0) return
  tk.querySelectorAll<HTMLElement>(".tbox").forEach((el) => {
    const idx = parseInt(el.dataset.idx ?? "", 10)
    const row = rows.value[idx]
    if (row && (row.wMode || "roll") === "fit") {
      const w = el.offsetWidth / scale
      if (fitWidths.value[idx] !== w) fitWidths.value = { ...fitWidths.value, [idx]: w }
    }
  })
})

// ---- 行の追加削除・サイズ編集 ----
function addRow() {
  pushUndo(snapDesign())
  const r = newRow()
  r.yMm = nextFreeY()
  rows.value.push(r)
  selectedIdx.value = rows.value.length - 1
  syncPanels()
}
function delRow() {
  if (selectedIdx.value === null || selectedIdx.value >= rows.value.length) return
  pushUndo(snapDesign())
  rows.value.splice(selectedIdx.value, 1)
  selectedIdx.value = null
  syncPanels()
}
function addSize() {
  sizes.value.push({ name: "", mm: 6 }) // hub: pushUndo なし（ミラー）
}
function removeSize(i: number) {
  sizes.value.splice(i, 1)
}
function toggleSizePanel() {
  sizePanelOpen.value = !sizePanelOpen.value
}
function onSizeName(e: Event, i: number) {
  sizes.value[i].name = (e.target as HTMLInputElement).value.trim()
}
function onSizeMm(e: Event, i: number) {
  sizes.value[i].mm = parseFloat((e.target as HTMLInputElement).value) || 0
}

// ---- グラフィックの追加削除 ----
function newGraphic(kind: "line" | "box"): EditorGraphic {
  return { kind, xMm: 0, yMm: nextFreeY(), widthMm: 30, heightMm: 20, thicknessMm: 0.4, cornerRadiusMm: 0 }
}
function addLine() {
  pushUndo(snapDesign())
  graphics.value.push(newGraphic("line"))
  selectGraphic(graphics.value.length - 1)
}
function addBox() {
  pushUndo(snapDesign())
  graphics.value.push(newGraphic("box"))
  selectGraphic(graphics.value.length - 1)
}
function delGraphic() {
  if (selectedGIdx.value === null || selectedGIdx.value >= graphics.value.length) return
  pushUndo(snapDesign())
  graphics.value.splice(selectedGIdx.value, 1)
  selectedGIdx.value = null
  syncPanels()
}

// ---- 詳細パネルの入力（hub のハンドラミラー・pushUndo の位置も同一） ----
function onSourceChange(e: Event) {
  if (selRow.value === null) return
  selRow.value!.source = (e.target as HTMLSelectElement).value as "field" | "text"
}
function onFieldKey(e: Event) {
  if (selRow.value === null) return
  pushUndo(snapDesign())
  selRow.value!.field = (e.target as HTMLInputElement).value.trim()
}
function onFixedText(e: Event) {
  if (selRow.value === null) return
  pushUndo(snapDesign())
  selRow.value!.text = (e.target as HTMLInputElement).value
}
function onPrefix(e: Event) {
  if (selRow.value === null) return
  pushUndo(snapDesign())
  selRow.value!.prefix = (e.target as HTMLInputElement).value
}
function onFormat(e: Event) {
  if (selRow.value === null) return
  pushUndo(snapDesign())
  selRow.value!.format = (e.target as HTMLInputElement).value.trim()
}
function onSizeSel(e: Event) {
  if (selRow.value === null) return
  selRow.value!.size = (e.target as HTMLSelectElement).value
}
function onBold(e: Event) { if (selRow.value === null) return; selRow.value!.bold = (e.target as HTMLInputElement).checked }
function onItalic(e: Event) { if (selRow.value === null) return; selRow.value!.italic = (e.target as HTMLInputElement).checked }
function onUnderline(e: Event) { if (selRow.value === null) return; selRow.value!.underline = (e.target as HTMLInputElement).checked }
function onX(e: Event) {
  if (selRow.value === null) return
  selRow.value!.xMm = Math.max(0, parseFloat((e.target as HTMLInputElement).value) || 0)
}
function onY(e: Event) {
  if (selRow.value === null) return
  selRow.value!.yMm = Math.max(0, parseFloat((e.target as HTMLInputElement).value) || 0)
}
function onWMode(e: Event) {
  if (selRow.value === null) return
  const v = (e.target as HTMLSelectElement).value
  selRow.value!.wMode = v
  // mm 切替時に幅が未設定ならラベル幅を初期値（hub ミラー・幾何フォールバック 62）
  if (v === "mm" && !selRow.value!.wMm) selRow.value!.wMm = Number(labelWidth.value) || 62
  syncPanels()
}
function onWMm(e: Event) {
  if (selRow.value === null) return
  selRow.value!.wMm = Math.max(0, parseFloat((e.target as HTMLInputElement).value) || 0)
}
function onAlign(e: Event) {
  if (selRow.value === null) return
  selRow.value!.align = (e.target as HTMLSelectElement).value
}
function onGridStepChange() {
  // hub ミラー: gridStep 変更後スナップショットを push（変更前の capture ではない point-in-time 動作）
  pushUndo(snapDesign())
}
// graphic 詳細入力（hub bindGraphicInput ミラー: 1 keystroke ごと pushUndo＋NaN 安全）
function mkGraphicSetter(key: "xMm" | "yMm" | "widthMm" | "heightMm" | "thicknessMm" | "cornerRadiusMm") {
  return (e: Event) => {
    if (selG.value === null) return
    const n = parseFloat((e.target as HTMLInputElement).value)
    ;(selG.value as unknown as Record<string, number>)[key] = isNaN(n) ? 0 : n
  }
}
const onGdX = mkGraphicSetter("xMm")
const onGdY = mkGraphicSetter("yMm")
const onGdW = mkGraphicSetter("widthMm")
const onGdH = mkGraphicSetter("heightMm")
const onGdT = mkGraphicSetter("thicknessMm")
const onGdR = mkGraphicSetter("cornerRadiusMm")

// ---- デザイン入出力（hub collectDesign/loadDesignIntoEditor ミラー） ----
function collectDesign(): TicketDesign {
  const fm: Record<string, number> = {}
  sizes.value.forEach((s) => { if (s.name && s.mm > 0) fm[s.name] = s.mm })
  const out: TicketDesign = {
    id: designId.value.trim(),
    name: designName.value.trim(),
    label: { widthMm: Number(labelWidth.value) || 0, continuous: continuous.value, autoCut: autoCut.value },
    orientation: orientation.value,
    gridMm: Number(gridStep.value) || 5,
    fontSizesMm: fm,
    rows: rows.value.map((r) => {
      const o: DesignRow = {}
      if (r.source === "field") { o.field = r.field; if (r.prefix) o.prefix = r.prefix; if (r.format) o.format = r.format }
      else { o.text = r.text }
      const st: DesignStyle = {}
      if (r.size) st.size = r.size
      if (r.bold) st.bold = true
      if (r.italic) st.italic = true
      if (r.underline) st.underline = true
      if (Object.keys(st).length) o.style = st
      o.xMm = r.xMm
      o.yMm = r.yMm
      o.wMode = r.wMode || "roll"
      o.align = r.align || "left"
      if (r.wMode === "mm") o.wMm = r.wMm
      return o
    }),
  }
  if (graphics.value.length) out.graphics = graphics.value.map((g) => {
    const o: GraphicElement = { kind: g.kind, xMm: g.xMm, yMm: g.yMm, widthMm: g.widthMm, thicknessMm: g.thicknessMm }
    if (g.kind === "box") { o.heightMm = g.heightMm; if (g.cornerRadiusMm) o.cornerRadiusMm = g.cornerRadiusMm }
    return o
  })
  return out
}
function loadDesignIntoEditor(d: TicketDesign) {
  designId.value = d.id || ""
  designName.value = d.name || ""
  labelWidth.value = (d.label?.widthMm) || 62
  continuous.value = !!(d.label?.continuous)
  autoCut.value = !!(d.label?.autoCut)
  orientation.value = d.orientation === "landscape" ? "landscape" : "portrait"
  // グリッド幅をデザインごとに復元（続きの編集で位置が想定外に動くのを防止）
  setGridStep(d.gridMm && d.gridMm > 0 ? d.gridMm : 5)
  sizes.value = Object.keys(d.fontSizesMm ?? {}).map((k) => ({ name: k, mm: d.fontSizesMm![k] }))
  if (!sizes.value.length) sizes.value = [{ name: "large", mm: 9 }, { name: "base", mm: 6 }, { name: "small", mm: 5 }]
  rows.value = (d.rows ?? []).map((r) => ({
    source: r.text !== undefined ? "text" : "field",
    field: r.field ?? "",
    text: r.text ?? "",
    prefix: r.prefix ?? "",
    size: r.style?.size ?? "",
    bold: !!r.style?.bold,
    italic: !!r.style?.italic,
    underline: !!r.style?.underline,
    format: r.format ?? "",
    xMm: r.xMm!,
    yMm: r.yMm!,
    wMode: r.wMode!,
    wMm: r.wMm,
    align: r.align!,
  }))
  if (!rows.value.length) rows.value = [newRow()]
  // 旧デザイン（位置なし）は縦積み position へ自動移行
  let yCursor = 0
  rows.value.forEach((r) => {
    if (r.xMm === undefined || r.yMm === undefined) {
      r.xMm = 0
      r.yMm = Math.round(yCursor * 10) / 10
      if (!r.wMode) r.wMode = "roll"
      if (!r.align) r.align = "left"
    }
    yCursor += rowHeightMm(r)
  })
  selectedIdx.value = null
  selectedGIdx.value = null
  // 読み込み＝新しい編集の基準: 履歴（元に戻す／やり直し）はクリア
  undoStack.value.length = 0
  redoStack.value.length = 0
  pendingSnap = null
  graphics.value = (d.graphics ?? []).map((g) => ({
    kind: g.kind,
    xMm: g.xMm,
    yMm: g.yMm,
    widthMm: g.widthMm,
    heightMm: g.heightMm,
    thicknessMm: g.thicknessMm === undefined ? 0.4 : g.thicknessMm,
    cornerRadiusMm: g.cornerRadiusMm === undefined ? 0 : g.cornerRadiusMm,
  }))
  fitWidths.value = {}
  canvasVisible.value = true
  syncPanels()
  // 描画後に autoFitCheck（収まらなければ fit ON → 再描画は reactive）
  nextTick(() => { autoFitCheck() })
}

// ---- API（$fetch・vms プロキシ経由・エラーは errMsg で表示） ----
function errMsg(e: unknown): string {
  const err = e as { data?: { statusMessage?: string; message?: string }; message?: string }
  return err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? String(e)
}

async function loadDesigns() {
  try {
    const res = await $fetch<{ designs?: TicketDesign[] }>("/api/designs")
    designs.value = res.designs ?? []
    toast.add({ title: `designs: ${designs.value.length} 件`, color: 'success', duration: 4000 })
    // hub ミラー: 一覧があれば先頭を選択（保存/削除後の再読込も同じ経路）
    if (designs.value.length) {
      selectedDesignId.value = designs.value[0]!.id
      selectDesign(designs.value[0]!.id)
    }
  } catch (e) {
    toast.add({ title: `デザイン取得失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  }
}
function selectDesign(id: string) {
  const hit = designs.value.find((d) => d.id === id)
  if (hit) loadDesignIntoEditor(hit)
  else loadDesignIntoEditor({ id, name: "", label: { widthMm: 62, continuous: true, autoCut: true }, fontSizesMm: {}, rows: [] })
}
function onDesignChange() {
  selectDesign(selectedDesignId.value)
}
function newDesign() {
  loadDesignIntoEditor({ id: "", name: "", label: { widthMm: 62, continuous: true, autoCut: true }, fontSizesMm: {}, rows: [] })
}
async function save() {
  busySave.value = true
  try {
    const res = await $fetch<{ result?: string }>("/api/designs", { method: "POST", body: { design: collectDesign() } })
    toast.add({ title: `保存しました（designs タブ・${res.result ?? ""}）`, color: 'success', duration: 4000 })
    await loadDesigns()
  } catch (e) {
    toast.add({ title: `保存失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    busySave.value = false
  }
}
async function delDesign() {
  const id = designId.value.trim()
  if (!id) { toast.add({ title: "削除するデザインを選択してください", color: 'error', duration: 7000 }); return }
  busyDelete.value = true
  try {
    await $fetch("/api/designs?id=" + encodeURIComponent(id), { method: "DELETE" })
    toast.add({ title: "削除しました", color: 'success', duration: 4000 })
    await loadDesigns()
  } catch (e) {
    toast.add({ title: `削除失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    busyDelete.value = false
  }
}
async function loadEvents() {
  try {
    const res = await $fetch<{ entries?: CatalogEntry[] }>("/api/catalog")
    catalogEvents.value = res.entries ?? []
    toast.add({ title: `イベント: ${catalogEvents.value.length} 件`, color: 'success', duration: 4000 })
    await loadMappingCols()
  } catch (e) {
    toast.add({ title: `catalog 読み込み失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  }
}
async function loadMappingCols() {
  const ev = selectedEvent.value
  if (!ev) return
  try {
    const res = await $fetch<{ mapping?: { printColumns?: string[] } }>("/api/mapping?event=" + encodeURIComponent(ev))
    if (res.mapping) mapCols.value = res.mapping.printColumns ?? []
  } catch {
    /* 取得失敗は無視（hub ミラー・field キー補完は従来値のまま） */
  }
}
async function testPrint() {
  const ev = selectedEvent.value
  if (!ev) { toast.add({ title: "（設定）テスト印刷の対象イベントを選択してください", color: 'error', duration: 7000 }); return }
  busyTest.value = true
  try {
    const res = await $fetch<{ job?: { id: string } }>("/api/designs/test", { method: "POST", body: { eventId: ev, design: collectDesign() } })
    toast.add({ title: `テスト job を投入しました（job ${res.job?.id ? res.job.id.slice(0, 8) : "?"}）`, color: 'success', duration: 4000 })
  } catch (e) {
    toast.add({ title: `テスト印刷投入失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    busyTest.value = false
  }
}
function zoomOut() {
  if (zoomIdx.value > 0) zoomIdx.value--
}
function zoomIn() {
  if (zoomIdx.value < ZOOM_STEPS.length - 1) zoomIdx.value++
}

// ---- 起動（hub: designs/events は手動ボタンだが、vms ではマウント時に自動読み込み） ----
onMounted(() => {
  document.addEventListener("mousedown", onDown)
  document.addEventListener("mousemove", onMove)
  document.addEventListener("mouseup", onUp)
  document.addEventListener("keydown", onKeydown)
  window.addEventListener("resize", onResize)
  void loadDesigns()
  void loadEvents()
})
onUnmounted(() => {
  document.removeEventListener("mousedown", onDown)
  document.removeEventListener("mousemove", onMove)
  document.removeEventListener("mouseup", onUp)
  document.removeEventListener("keydown", onKeydown)
  window.removeEventListener("resize", onResize)
})
</script>

<template>
  <div class="designerWrap">
    <!-- header: id/name＋保存＋テスト印刷
         2026-12-31: Nuxt UI ネイティブ化（UFormField/UInput・UButton の loading・セマンティックカラー） -->
    <div class="hdr">
      <span class="hdrTitle">DESIGNER — 券面デザイン</span>
      <UFormField label="id（英数・-・_）">
        <UInput v-model="designId" placeholder="default" class="w-[150px]" />
      </UFormField>
      <UFormField label="name（表示名）">
        <UInput v-model="designName" placeholder="デフォルト券面" class="w-[150px]" />
      </UFormField>
      <!-- spinner span は UButton の :loading（内蔵スピナー・disabled も同時に担保）へ
           ラベルの 処理中…／通常 の条件分岐は従来どおり残す -->
      <UButton :loading="busySave" @click="save">{{ busySave ? "処理中…" : "保存" }}</UButton>
      <UButton variant="outline" color="neutral" :loading="busyTest" @click="testPrint">{{ busyTest ? "処理中…" : "テスト印刷" }}</UButton>
      <!-- 保管ノートは ?（ヘルプ）へ退避（2026-12-30・コンテンツ集中）: 普段はヘッダーに出さない
           2026-12-31: ? トリガーは index.vue と同じ流儀（ghost・xs・右寄せは hdrHelp 維持） -->
      <UButton
        class="hdrHelp"
        variant="ghost"
        color="neutral"
        size="xs"
        :aria-expanded="helpOpen"
        title="使い方の説明"
        @click="helpOpen = !helpOpen"
      >?</UButton>
    </div>
    <!-- ? ヘルプパネル: 既定閉・? で開閉・閉じるボタンで閉（振る舞いは不変）
         2026-12-31: UCard 化（index.vue のヘルプパネルと同じ流儀・text-muted 本文＋outline 閉じる） -->
    <UCard v-if="helpOpen" class="mb-3">
      <p class="text-xs text-muted">designs タブ保管・印刷時に print_job へ同梱</p>
      <UButton class="mt-2" size="sm" variant="outline" color="neutral" @click="helpOpen = false">閉じる</UButton>
    </UCard>

    <!-- デザインバー: 選択・新規・削除
         2026-12-31: USelect 化（v-model の反映は @update:modelValue より先＝onDesignChange は
         更新後の selectedDesignId を読む・従来動作と同一）。削除は danger 規約の error outline へ -->
    <div class="bar">
      <span class="barLabel">デザイン</span>
      <USelect v-model="selectedDesignId" :items="designItems" class="barSelect" @update:modelValue="onDesignChange" />
      <UButton variant="outline" color="neutral" @click="newDesign">新規</UButton>
      <UButton color="error" variant="outline" :loading="busyDelete" @click="delDesign">{{ busyDelete ? "処理中…" : "削除" }}</UButton>
    </div>

    <div class="layout">
      <!-- 左: キャンバス（券面プレビュー＋ドラッグ配置）
           券面 artwork（.ticket/.tbox/.tgraphic の色）はミラーのまま据え置き（2026-12-31 変換規約） -->
      <div v-show="canvasVisible" class="canvas">
        <div class="secLabel">プレビュー（ボックスをドラッグで配置・重なりは同一点を再クリックで奥の対象へ・approximate）</div>
        <div class="canvasBar">
          <label class="chk"><input type="checkbox" v-model="gridSnap" /><span>グリッド吸着</span></label>
          <!-- 2026-12-31: USelect 化（onGridStepChange は point-in-time の hub ミラー＝順序不問） -->
          <USelect v-model="gridStep" :items="gridStepItems" class="gridSel" @update:modelValue="onGridStepChange" />
          <span class="muted">mm グリッド</span>
          <span class="muted">表示倍率</span>
          <UButton size="sm" variant="outline" color="neutral" :disabled="fitWidth" @click="zoomOut">−</UButton>
          <span class="muted">{{ zoomLabel }}</span>
          <UButton size="sm" variant="outline" color="neutral" :disabled="fitWidth" @click="zoomIn">＋</UButton>
          <label class="chk"><input type="checkbox" v-model="fitWidth" /><span>横幅に fit</span></label>
        </div>
        <!-- 選択メッセージ行: 行数固定・常時領域予約（券面位置をクリック間で不変に保つ） -->
        <div class="selLine muted">{{ selInfo }}</div>
        <div ref="ticketWrapEl" class="ticketWrap">
          <div ref="ticketEl" class="ticket" :style="ticketStyle">
            <div v-for="(r, i) in rows" :key="i" class="tbox" :class="{ sel: selectedIdx === i }" :data-idx="i" :style="boxStyle(r)">
              {{ rowText(r) }}
            </div>
            <div v-for="(g, gi) in graphics" :key="'g' + gi" class="tgraphic" :class="{ sel: selectedGIdx === gi }" :data-gidx="gi" :data-kind="g.kind" :style="graphicStyle(g)">
              <span v-if="selectedGIdx === gi" class="ghandle"></span>
            </div>
          </div>
        </div>
        <div class="totalH">{{ totalHText }}</div>
      </div>

      <!-- 右: aside（設定領域） -->
      <aside v-show="canvasVisible" class="aside">
        <div class="secLabel">ラベル設定</div>
        <div class="rowGrid">
          <!-- 2026-12-31: UFormField/UInput・USelect 化（v-model のみ・ロジック不変） -->
          <div>
            <UFormField label="ラベル幅 (mm)">
              <UInput type="number" v-model="labelWidth" class="numInput" />
            </UFormField>
          </div>
          <label class="chk"><input type="checkbox" v-model="continuous" /><span>連続用紙</span></label>
          <label class="chk"><input type="checkbox" v-model="autoCut" /><span>自動カット</span></label>
          <div>
            <UFormField label="印刷方向">
              <USelect v-model="orientation" :items="orientationItems" class="selSm" />
            </UFormField>
          </div>
        </div>

        <div class="secLabel">文字サイズ（名前 → mm）</div>
        <!-- 概要（読み取り専用）は常時表示・編集パネルは既定非表示でトグルから表示
             2026-12-31: 入力欄は onSizeName/onSizeMm が e.target.value を読むためネイティブ input を
             維持（UInput 化はハンドラ修正が必要＝データロジック不変の規約に抵触） -->
        <div v-show="!sizePanelOpen" class="muted">{{ sizeSummaryText }}</div>
        <div v-show="sizePanelOpen">
          <div v-for="(s, i) in sizes" :key="i" class="sizeRow">
            <input :value="s.name" placeholder="名前" class="sizeName" @input="onSizeName($event, i)" />
            <input type="number" :value="s.mm" class="sizeMm" @input="onSizeMm($event, i)" />
            <UButton size="sm" variant="outline" color="neutral" @click="removeSize(i)">削除</UButton>
          </div>
        </div>
        <!-- 操作行: 同一行・gap 10px・flex:1 なし＝自然幅（折叠＋操作行のレイアウト規約・2026-12-27）
             2026-12-31: UButton 化しても .sizeBtnRow button（flex:0 0 auto）は <button> 要素に一致し
             続けるため自然幅・同一行を維持。toggle は panel/概要/サイズ追加の hidden を一括切替（不変） -->
        <div class="sizeBtnRow">
          <UButton v-show="sizePanelOpen" size="sm" variant="outline" color="neutral" @click="addSize">サイズ追加</UButton>
          <UButton size="sm" variant="outline" color="neutral" @click="toggleSizePanel">{{ sizePanelOpen ? "編集を閉じる" : "サイズを編集" }}</UButton>
        </div>

        <div class="secLabel">券面項目（ボックス）— リストから選択・重なり後も選べる</div>
        <div class="boxList">
          <div v-for="(r, i) in rows" :key="i" class="boxItem" :class="{ selRow: selectedIdx === i }" @click="selectRow(i)">
            <span class="num">#{{ i + 1 }}</span>
            <span class="txt">{{ rowPreview(r) }}</span>
          </div>
        </div>
        <!-- 2026-12-31: UButton 化（.btnRow button の flex:1 は UButton の <button> に一致・
             justify-center で従来の中央寄せを維持・danger は error outline 規約） -->
        <div class="btnRow">
          <UButton size="sm" variant="outline" color="neutral" class="justify-center" @click="addRow">＋ 行追加</UButton>
          <UButton size="sm" color="error" variant="outline" class="justify-center" :disabled="selectedIdx === null" @click="delRow">選択を削除</UButton>
        </div>

        <!-- 詳細パネル: 非制御入力（data-in＋syncPanels の el.value 直書き＋on* が e.target を読む）
             のためネイティブ input/select/checkbox を維持（2026-12-31・hub renderDetailPanel ミラー。
             UInput/USelect 化はハンドラと syncPanels の修正が必要＝データロジック不変の規約に抵触） -->
        <div v-if="selRow" class="secLabel">選択中の項目 — 詳細</div>
        <div v-if="selRow" ref="detailEl" class="detailPanel">
          <div class="detailGroup">
            <div>
              <label class="lbl">ソース</label>
              <select class="selW" :value="selRow.source" @change="onSourceChange">
                <option value="field">field（データ欄）</option>
                <option value="text">text（固定文字）</option>
              </select>
            </div>
            <div v-show="isFieldSrc">
              <label class="lbl">field キー</label>
              <input class="inpW" data-in="field" placeholder="field キー" list="fieldKeys" @input="onFieldKey($event)" />
            </div>
            <div v-show="!isFieldSrc">
              <label class="lbl">固定文</label>
              <input class="inpW" data-in="text" placeholder="固定文" @input="onFixedText($event)" />
            </div>
            <div v-show="isFieldSrc">
              <label class="lbl">prefix</label>
              <input class="inpW" data-in="prefix" placeholder="prefix" @input="onPrefix($event)" />
            </div>
            <div v-show="isFieldSrc">
              <label class="lbl">format</label>
              <input class="inpW" data-in="format" placeholder="format（例 hh:mm）" @input="onFormat($event)" />
            </div>
          </div>
          <div class="detailGroup">
            <div>
              <label class="lbl">サイズ</label>
              <select class="selW" :value="selRow.size" @change="onSizeSel">
                <option value="">既定(base)</option>
                <option v-for="s in sizes" :key="s.name" :value="s.name">{{ s.name }}</option>
              </select>
            </div>
            <label class="chk"><input type="checkbox" :checked="selRow.bold" @change="onBold($event)" /><span>太字</span></label>
            <label class="chk"><input type="checkbox" :checked="selRow.italic" @change="onItalic($event)" /><span>斜体</span></label>
            <label class="chk"><input type="checkbox" :checked="selRow.underline" @change="onUnderline($event)" /><span>下線</span></label>
          </div>
          <div class="detailGroup">
            <div>
              <label class="lbl">x (mm)</label>
              <input type="number" step="0.5" class="numSm" data-in="x" @input="onX($event)" />
            </div>
            <div>
              <label class="lbl">y (mm)</label>
              <input type="number" step="0.5" class="numSm" data-in="y" @input="onY($event)" />
            </div>
            <div>
              <label class="lbl">幅モード</label>
              <select class="selW" :value="selRow.wMode || 'roll'" @change="onWMode($event)">
                <option value="fit">fit（自動）</option>
                <option value="mm">mm</option>
                <option value="roll">roll（ロール幅）</option>
              </select>
            </div>
            <div>
              <label class="lbl">幅 (mm)</label>
              <input type="number" step="0.5" class="numSm" data-in="wMm" :disabled="selRow.wMode !== 'mm'" @input="onWMm($event)" />
            </div>
            <div>
              <label class="lbl">寄せ</label>
              <select class="selW" :value="selRow.align || 'left'" @change="onAlign($event)">
                <option value="left">左</option>
                <option value="center">中央</option>
                <option value="right">右</option>
              </select>
            </div>
          </div>
        </div>

        <div class="secLabel">グラフィック（線／枠）— 区切り線・枠・角丸（実印刷は P4 でラスタ描画）</div>
        <!-- 2026-12-31: UButton 化（行の btnRow と同じ流儀・danger は error outline） -->
        <div class="btnRow">
          <UButton size="sm" variant="outline" color="neutral" class="justify-center" @click="addLine">＋ 線</UButton>
          <UButton size="sm" variant="outline" color="neutral" class="justify-center" @click="addBox">＋ 枠（box）</UButton>
          <UButton size="sm" color="error" variant="outline" class="justify-center" :disabled="selectedGIdx === null" @click="delGraphic">選択を削除</UButton>
        </div>
        <div class="boxList">
          <div v-for="(g, gi) in graphics" :key="'g' + gi" class="boxItem" :class="{ selRow: selectedGIdx === gi }" @click="selectGraphic(gi)">
            <span class="num">#{{ gi + 1 }}</span>
            <span class="txt">{{ graphicSummary(g) }}</span>
          </div>
        </div>
        <!-- graphic 詳細も同様: 非制御入力のためネイティブ維持（上記 selRow 詳細の注記と同一・2026-12-31） -->
        <div v-if="selG" class="secLabel">選択中の graphic — 詳細</div>
        <div v-if="selG" ref="graphicDetailEl" class="detailPanel">
          <div class="detailGroup">
            <div>
              <label class="lbl">x (mm)</label>
              <input type="number" step="0.5" class="numSm" data-in="x" @input="onGdX($event)" />
            </div>
            <div>
              <label class="lbl">y (mm)</label>
              <input type="number" step="0.5" class="numSm" data-in="y" @input="onGdY($event)" />
            </div>
            <div>
              <label class="lbl">幅／長さ (mm)</label>
              <input type="number" step="0.5" class="numSm" data-in="w" @input="onGdW($event)" />
            </div>
            <div v-show="selG.kind === 'box'">
              <label class="lbl">高さ (mm)</label>
              <input type="number" step="0.5" class="numSm" data-in="h" @input="onGdH($event)" />
            </div>
            <div>
              <label class="lbl">太さ (mm)</label>
              <input type="number" step="0.1" class="numSm" data-in="t" @input="onGdT($event)" />
            </div>
            <div v-show="selG.kind === 'box'">
              <label class="lbl">角丸 (mm)</label>
              <input type="number" step="0.5" class="numSm" data-in="r" @input="onGdR($event)" />
            </div>
          </div>
        </div>

        <div class="secLabel">テスト印刷の対象イベント</div>
        <!-- 2026-12-31: USelect 化（loadMappingCols は v-model 反映後の selectedEvent を読む・従来動作と同一） -->
        <USelect v-model="selectedEvent" :items="eventItems" class="selW" @update:modelValue="loadMappingCols" />
        <p class="muted testNote">サンプル値でテスト job を印刷キューへ投入します（RUNNER が接続っていれば印刷されます）。</p>
      </aside>
    </div>

    <!-- field キー補完（システム項目＋MAPPER printColumns） -->
    <datalist id="fieldKeys">
      <option v-for="k in fieldKeys" :key="k" :value="k" />
    </datalist>
  </div>
</template>

<style scoped>
/* 2026-12-31: Nuxt UI ネイティブ化に伴い、アプリ側の面・枠・文字色をセマンティックトークン
   （--ui-*）へ。券面 artwork（.ticket 等）は hub ミラーのため据え置き。 */
.designerWrap { padding: 20px 0; max-width: 1240px; margin: 0 auto; }

/* header / デザインバー（hub の .header/.bar ミラー）
   2026-12-31: bg-white→bg-elevated・border-gray→border-default 相当。
   .hdrField/.hdrLabel/.hdrInput は UFormField/UInput 化により不要となり削除 */
.hdr { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; background: var(--ui-bg-elevated); border: 1px solid var(--ui-border); border-radius: 8px; padding: 12px 16px; margin-bottom: 12px; }
.hdrTitle { font-size: 18px; font-weight: 700; margin-right: 4px; }
.hdrNote { margin-left: auto; }
.hdrHelp { margin-left: auto; } /* ?（ヘルプ）ボタン・保管ノートと同じ右寄せ（UButton の root に適用） */
.bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; background: var(--ui-bg-elevated); border: 1px solid var(--ui-border); border-radius: 8px; padding: 10px 16px; margin-bottom: 12px; }
.barLabel { font-size: 12px; font-weight: 600; margin: 0; }
.barSelect { width: 200px; } /* USelect の root に適用（幅は従来どおり） */

/* 2カラム（狭い画面では縦積み・hub の @media 980px ミラー） */
.layout { display: flex; align-items: stretch; gap: 16px; }
.canvas { flex: 1 1 0; min-width: 0; background: var(--ui-bg-elevated); border: 1px solid var(--ui-border); border-radius: 8px; padding: 16px; }
.aside { flex: 0 0 auto; width: 430px; background: var(--ui-bg-elevated); border: 1px solid var(--ui-border); border-radius: 8px; padding: 16px; }
@media (max-width: 980px) { .layout { flex-direction: column; } .aside { width: 100%; } }

.secLabel { font-size: 13px; font-weight: 700; color: var(--ui-text-highlighted); margin: 14px 0 8px; border-bottom: 1px solid var(--ui-border-muted); padding-bottom: 4px; }
.lbl { display: block; margin-bottom: 4px; font-weight: 600; font-size: 12px; }
.muted { color: var(--ui-text-muted); font-size: 11px; }

/* 入力（hub の select,input ミラー・詳細パネル等のネイティブ入力用）
   2026-12-31: 枠色をセマンティックトークンへ */
input, select { box-sizing: border-box; padding: 7px; border: 1px solid var(--ui-border); border-radius: 6px; font-size: 13px; }
.numInput { width: 84px; }
.selSm { min-width: 140px; }
.selW { width: 100%; }
.inpW { width: 100%; }
.numSm { width: 80px; }
.gridSel { width: 60px; } /* USelect の root に適用 */

/* 2026-12-31: .btn/.btn-primary/.btn-danger/.btnSmall は UButton へ置換したため削除
   （danger は color="error" variant="outline"・spinner は UButton の :loading へ） */

.rowGrid { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-bottom: 8px; }
.chk { display: flex; align-items: center; gap: 6px; font-weight: 400; font-size: 12px; }
.chk input { width: auto; margin: 0; }
.chk span { margin: 0; }

/* ボックスリスト＋選択中1件の詳細パネル（hub ミラー）
   2026-12-31: 灰系の枠・文字色をセマンティックトークンへ（選択時の青系アクセントは据え置き） */
.boxList { border: 1px solid var(--ui-border-muted); border-radius: 6px; margin-bottom: 8px; max-height: 230px; overflow: auto; }
.boxItem { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-bottom: 1px solid var(--ui-border-muted); cursor: pointer; font-size: 13px; }
.boxItem:last-child { border-bottom: none; }
.boxItem .num { font-weight: 700; color: var(--ui-text-muted); flex: 0 0 auto; }
.boxItem .txt { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.boxItem.selRow { background: #eef4ff; }
.boxItem.selRow .num { color: #2563eb; }
.detailPanel { border: 1px dashed var(--ui-border-muted); border-radius: 6px; padding: 10px; margin-bottom: 10px; }
.detailGroup { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end; margin-bottom: 8px; }
.detailGroup:last-child { margin-bottom: 0; }
.detailGroup > div { flex: 1; min-width: 105px; }
.detailGroup select, .detailGroup input { width: 100%; }
.btnRow { display: flex; gap: 8px; margin-bottom: 8px; }
.btnRow button { flex: 1; } /* UButton の root <button> にも一致（2026-12-31） */

/* 文字サイズ: 操作行は gap 10px・flex:1 なし＝自然幅（折叠＋操作行のレイアウト規約）
   2026-12-31: UButton 化しても .sizeBtnRow button は <button> 要素に一致し自然幅を維持 */
.sizeRow { display: flex; gap: 8px; margin-bottom: 8px; }
.sizeName { flex: 1; }
.sizeMm { flex: 0 0 auto; width: 80px; }
.sizeBtnRow { display: flex; gap: 10px; margin: 10px 0; }
.sizeBtnRow button { flex: 0 0 auto; } /* 縦積み化・flex:1 付与は行わない（過去事故の再発防止） */

/* キャンバスバー・選択メッセージ行（行数固定・常時領域予約） */
.canvasBar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 10px; }
.selLine { display: block; min-height: 1.6em; line-height: 1.6em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin: 2px 0 6px; }

/* 券面キャンバス（hub の .ticketWrap/.ticket/.tbox/.tgraphic ミラー）
   2026-12-31: 券面 artwork・選択ハイライトの色はミラーのまま据え置き（変換規約: プレビューの
   artwork は app chrome に影響しないため置換しない） */
.ticketWrap { overflow: auto; max-width: 100%; padding: 6px 0; }
.ticket { position: relative; border: 2px solid #333; background: #fff; }
.tbox { position: absolute; white-space: nowrap; border: 1px solid transparent; cursor: grab; user-select: none; box-sizing: border-box; padding: 0 4px; background: transparent; }
.tgraphic { position: absolute; box-sizing: border-box; cursor: grab; user-select: none; }
.tgraphic.sel { outline: 1px dashed #2563eb; }
.tgraphic:active { cursor: grabbing; }
.ghandle { position: absolute; display: block; right: -7px; bottom: -7px; width: 12px; height: 12px; background: #2563eb; border: 1px solid #fff; border-radius: 50%; cursor: nwse-resize; z-index: 5; }
/* 選択ハイライトは半透明に（重なり時に下のテキストが透けて見える） */
.tbox.sel { border: 1px solid #2563eb; background: rgba(37, 99, 235, 0.15); }
.tbox:active { cursor: grabbing; }
.totalH { font-size: 12px; font-weight: 600; margin-top: 10px; color: var(--ui-text-highlighted); }
.testNote { margin-top: 8px; }
</style>