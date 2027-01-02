<script setup lang="ts">
// 2027-01-02: ⋯ メニューの items を型注釈するため（自動 import されない型）
import type { DropdownMenuItem } from "@nuxt/ui"
// DESIGNER 券面デザイン（Nuxt ネイティブページ・2026-12-28）
// hub/src/designer-ui.ts の移植（幾何セマンティクスはミラー・§4.2 の TicketDesign 形式）。
//
// レイアウト（2027-01-02: 対象ごとに 3 段へ分離）:
//   A 対象バー（デザインセレクト＋id/name 表示＋⋯: 新規作成/複製/名前を変更/削除）
//   B 編集バー（↩︎↪︎ ＋ ＋テキスト/＋線/＋枠 ＋ 保存。狭い画面では下に sticky）
//   ＋2カラム: 左＝キャンバス（券面プレビュー＋ドラッグ配置）／右＝aside（印刷＋
//   ラベル設定＋文字サイズ＋ボックスリスト＋詳細パネル＋グラフィック）。狭い画面では縦積み。
//
// 認証（テナント会員）と membership は auth.global.ts ミドルウェア＋レイアウトが担保するため、
// ページ内の認証 UI（トークン入力／Google ボタン／アカウントバー）は持たない（2f23ee9 の設計）。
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
// 狭い画面でのプレビュー縦予算（ viewport 高さに対する比率 ）。詳細シートが開くと
// シートが下から重なるので、券面はさらに小さめに縮む（2027-01-02）
const PREVIEW_BUDGET = 0.34
const PREVIEW_BUDGET_SHEET = 0.22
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
// 2027-01-02: デザイン操作の段階開示（ユーザー方針）。
// view=選択のみ（属性は読み取り表示）／ edit=編集（name 入力・削除）／ new=新規作成（id/name 入力）
// 2027-01-02: UI 再整理（3 段分離）。view / edit / new の 3 モードを廃し、
// 「編集中かどうか」は常に編集可（ドラッグ・追加は開いてすぐできる）にした。
// 残す状態は「未保存の下書き（新規作成・複製）」だけ — id を入力・変更できるか否かの差。
const isDraft = ref(false)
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
// 2027-01-02: 狭い画面（スマホ）対応。
//  ・isNarrow: 980px 未満（.layout の縦積みと同じ境界）。レイアウトの切り替え判定に使う
//  ・detailOpen: 狭い画面では「選択中の詳細」を下部の半透明シート（オーバーレイ）で開く。
//    券面（上部 sticky）を見せたまま値を編集できるようにするため（PC は aside のまま）
const isNarrow = ref(false)
const detailOpen = ref(false)
const selInfo = ref("")

// ---- テスト印刷・field キー ----
const catalogEvents = ref<CatalogEntry[]>([])
const selectedEvent = ref("")
// 2027-01-02: 一覧読み込み中はヘッダーにスピナーを出す（Info トーストを廃止したため、ここで状態を示す）
const loadingDesigns = ref(false)
const loadingEvents = ref(false)
const loadingLists = computed(() => loadingDesigns.value || loadingEvents.value)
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
// 詳細パネル用（2027-01-01: ネイティブ select → USelect 化）。
// size の「既定(base)」＝保存値 '' は Reka UI が空文字項目値を禁じるためセンチネルで表現。
const SIZE_BASE = "__default__"
const sourceItems = [
  { label: "field（データ欄）", value: "field" },
  { label: "text（固定文字）", value: "text" },
]
const sizeSelectItems = computed(() => [
  { label: "既定(base)", value: SIZE_BASE },
  // 名前未入力のサイズ行は値 '' になるため項目化しない（Reka UI の空文字禁止を回避）
  ...sizes.value.filter((s) => s.name.trim() !== "").map((s) => ({ label: s.name, value: s.name })),
])
const wModeItems = [
  { label: "fit（自動）", value: "fit" },
  { label: "mm", value: "mm" },
  { label: "roll（ロール幅）", value: "roll" },
]
const alignItems = [
  { label: "左", value: "left" },
  { label: "中央", value: "center" },
  { label: "右", value: "right" },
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
}
function doUndo() {
  if (!undoStack.value.length) { toast.add({ title: "元に戻せる操作がありません", color: 'error', duration: 7000 }); return }
  redoStack.value.push(snapDesign())
  restoreSnap(undoStack.value.pop()!)
  // 2027-01-02: 「1 操作元に戻しました」トーストは廃止。プレビューが差し替わることで分かる。
  // 戻せる操作が無い場合の通知は、押したのに何も起きないことを示すので残す。
}
function doRedo() {
  if (!redoStack.value.length) { toast.add({ title: "やり直せる操作がありません", color: 'error', duration: 7000 }); return }
  undoStack.value.push(snapDesign())
  restoreSnap(redoStack.value.pop()!)
}
function onKeydown(e: KeyboardEvent) {
  // 狭い画面の詳細シートは Esc でも閉じる（× が見つからないときのため）
  if (e.key === "Escape" && isNarrow.value && detailOpen.value) { e.preventDefault(); closeDetail(); return }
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
// 狭い画面の高さ予算用。viewport 高さ（onResize で更新）
const viewportH = ref(0)
const ticketEl = ref<HTMLElement | null>(null)
const ticketWrapEl = ref<HTMLElement | null>(null)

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
  let s = Math.min(Math.max(avail / tw, 1), base * 4)
  // 狭い画面（横幅 fit を自動 ON にしたとき）券面が画面を縦に埋め、設定欄や詳細シートが
  // 写らなくなる。表示スケールに高さ予算を掛ける（描画専用で、hub の scale 数式は不変。
  // 手動ズーム時は利用者が倍率を選んでいるので適用しない）
  if (isNarrow.value && viewportH.value > 0) {
    const hMm = orientation.value === "landscape" ? geoLabelW.value : maxBottom.value + MARGIN_MM
    const ratio = detailOpen.value ? PREVIEW_BUDGET_SHEET : PREVIEW_BUDGET
    const budget = Math.max(120, Math.round(viewportH.value * ratio))
    if (hMm > 0) s = Math.min(s, budget / hMm)
  }
  return s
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

// ---- 詳細パネル（2027-01-01: Nuxt UI 化） ----
// 旧実装は非制御入力（data-in 属性＋syncPanels の el.value 直書き＋on* が e.target を読む）
// だったが、UInput/USelect/UCheckbox への controlled バインディング（:model-value＋
// @update:model-value）に置き換えた。選択切替・ドラッグ終了・Undo/Redo・読込による
// 外部変更は selRow/selG の reactive 再評価で自動的に入力欄へ反映されるため、
// syncPanels と detailEl/graphicDetailEl は不要となり削除した。
// ハンドラの意味（pushUndo の位置・クランプ・既定値フォールバック）は従来と同一。
// 数値入力は受信中の中間値（「12.」等）で input.value が空になるため、
// 空文字の update は無視して直前の値を保持する（入力中の値上書き防止）。

const selRow = computed(() =>
  selectedIdx.value !== null && selectedIdx.value < rows.value.length ? rows.value[selectedIdx.value] : null,
)
const selG = computed(() =>
  selectedGIdx.value !== null && selectedGIdx.value < graphics.value.length ? graphics.value[selectedGIdx.value] : null,
)
const isFieldSrc = computed(() => selRow.value?.source === "field")

// ---- 選択（行と graphic は排他・hub ミラー） ----
// 狭い画面では選択＝詳細シートの表示（タップ→値を触る、まで 1 操作で到達できるようにする）
function selectRow(i: number) {
  selectedIdx.value = i
  selectedGIdx.value = null
  selInfo.value = `ボックス ${i + 1} を選択中`
  if (isNarrow.value) detailOpen.value = true
}
function selectGraphic(i: number) {
  selectedIdx.value = null
  selectedGIdx.value = i
  if (isNarrow.value) detailOpen.value = true
}
function closeDetail() {
  detailOpen.value = false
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
  // タップ時に手指の震えで mousemove が 1〜3px 走る。これをドラッグ扱いすると
  // 「タップで選択」が成立せず、詳細シート（オーバーレイ）が出なかった（2027-01-02）
  if (!drag.moved && Math.abs(e.clientX - drag.px0) < 4 && Math.abs(e.clientY - drag.py0) < 4) return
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
  // 狭い画面: ドラッグ（移動）ではなくタップで選んだときだけ詳細シートを開く
  // （ドラッグ中にシートが出てくると券面が見えないため）
  if (isNarrow.value && !moved) detailOpen.value = true
}

function onResize() {
  const tw = ticketWrapEl.value
  if (tw) wrapWidth.value = tw.clientWidth
  viewportH.value = window.innerHeight
  autoFitCheck()
  // 狭い画面判定（980px 未満＝.layout が縦積みになる境界と同じ）
  const narrow = window.matchMedia("(max-width: 980px)").matches
  if (narrow !== isNarrow.value) {
    isNarrow.value = narrow
    // 広げたらシートは不要（aside のパネルに戻る）
    if (!narrow) detailOpen.value = false
  }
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
  // 追加直後は「何を表示するか」を決める操作なので、狭い画面ではシートを開く
  if (isNarrow.value) detailOpen.value = true
}
function delRow() {
  if (selectedIdx.value === null || selectedIdx.value >= rows.value.length) return
  pushUndo(snapDesign())
  rows.value.splice(selectedIdx.value, 1)
  selectedIdx.value = null
  detailOpen.value = false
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
// 2027-01-01: Nuxt UI 化。ハンドラは UInput/USelect/UCheckbox の値受け（@update:model-value）
// 方式へ変更。pushUndo の位置・クランプ・既定値フォールバックは旧 e.target 版と同一意味。
// 数値入力の空文字（受信中の中間値）は無視して直前の値を保持する（入力中の値上書き防止）。
function numVal(v: unknown): number | null {
  const s = String(v ?? "")
  if (s === "") return null
  const n = parseFloat(s)
  return isNaN(n) ? null : n
}
function onSizeName(v: unknown, i: number) {
  sizes.value[i].name = String(v ?? "").trim()
}
function onSizeMm(v: unknown, i: number) {
  const n = numVal(v)
  if (n === null) return
  sizes.value[i].mm = n || 0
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
  detailOpen.value = false
}

// ---- 詳細パネルの入力（hub のハンドラミラー・pushUndo の位置も同一） ----
// 2027-01-01: Nuxt UI 化（値受け方式）。size の「既定(base)」はセンチネル SIZE_BASE で表現
// （Reka UI の Select は項目値に空文字列を禁じる・保存値は従来どおり ''）。
function onSourceChange(v: unknown) {
  if (selRow.value === null) return
  selRow.value!.source = String(v) as "field" | "text"
}
function onFieldKey(v: unknown) {
  if (selRow.value === null) return
  pushUndo(snapDesign())
  selRow.value!.field = String(v ?? "").trim()
}
function onFixedText(v: unknown) {
  if (selRow.value === null) return
  pushUndo(snapDesign())
  selRow.value!.text = String(v ?? "")
}
function onPrefix(v: unknown) {
  if (selRow.value === null) return
  pushUndo(snapDesign())
  selRow.value!.prefix = String(v ?? "")
}
function onFormat(v: unknown) {
  if (selRow.value === null) return
  pushUndo(snapDesign())
  selRow.value!.format = String(v ?? "").trim()
}
function onSizeSel(v: unknown) {
  if (selRow.value === null) return
  const s = String(v)
  selRow.value!.size = s === SIZE_BASE ? "" : s
}
function onBold(v: unknown) { if (selRow.value === null) return; selRow.value!.bold = !!v }
function onItalic(v: unknown) { if (selRow.value === null) return; selRow.value!.italic = !!v }
function onUnderline(v: unknown) { if (selRow.value === null) return; selRow.value!.underline = !!v }
function onX(v: unknown) {
  if (selRow.value === null) return
  const n = numVal(v)
  if (n === null) return
  selRow.value!.xMm = Math.max(0, n)
}
function onY(v: unknown) {
  if (selRow.value === null) return
  const n = numVal(v)
  if (n === null) return
  selRow.value!.yMm = Math.max(0, n)
}
function onWMode(v: unknown) {
  if (selRow.value === null) return
  const s = String(v)
  selRow.value!.wMode = s
  // mm 切替時に幅が未設定ならラベル幅を初期値（hub ミラー・幾何フォールバック 62）
  if (s === "mm" && !selRow.value!.wMm) selRow.value!.wMm = Number(labelWidth.value) || 62
}
function onWMm(v: unknown) {
  if (selRow.value === null) return
  const n = numVal(v)
  if (n === null) return
  selRow.value!.wMm = Math.max(0, n)
}
function onAlign(v: unknown) {
  if (selRow.value === null) return
  selRow.value!.align = String(v)
}
function onGridStepChange() {
  // hub ミラー: gridStep 変更後スナップショットを push（変更前の capture ではない point-in-time 動作）
  pushUndo(snapDesign())
}
// graphic 詳細入力（hub bindGraphicInput ミラー: NaN 安全。2027-01-01: 値受け方式へ。
// 空文字＝受信中の中間値は無視、数値のみ反映）
function mkGraphicSetter(key: "xMm" | "yMm" | "widthMm" | "heightMm" | "thicknessMm" | "cornerRadiusMm") {
  return (v: unknown) => {
    if (selG.value === null) return
    const n = numVal(v)
    if (n === null) return
    ;(selG.value as unknown as Record<string, number>)[key] = n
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
  // 描画後に autoFitCheck（収まらなければ fit ON → 再描画は reactive）
  nextTick(() => { autoFitCheck() })
}

// ---- API（$fetch・vms プロキシ経由・エラーは errMsg で表示） ----
function errMsg(e: unknown): string {
  const err = e as { data?: { statusMessage?: string; message?: string }; message?: string }
  return err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? String(e)
}

// keep: 保存後の再読込で「編集中の券面」をそのまま残したいとき true（2027-01-02）。
// 従来は保存のたびに一覧の先頭デザインへ切り替わり、編集途中の券面が別物に差し替わって
// 見えていた（保存＝編集終了、ではないため）。一覧（designs タブ）は更新するが、
// キャンバスの内容と選択中の id は触らない。
async function loadDesigns(opts: { keep?: boolean } = {}) {
  loadingDesigns.value = true
  try {
    const res = await $fetch<{ designs?: TicketDesign[] }>("/api/designs")
    designs.value = res.designs ?? []
    // 2027-01-02: 成功時の「designs: N 件」トーストは廃止（Info 相当）。読み込み中はヘッダーのスピナーで示す
    // hub ミラー: 一覧があれば先頭を選択（初読込・削除後の再読込は同じ経路）
    if (designs.value.length) {
      const keepCurrent = opts.keep && designs.value.some((d) => d.id === selectedDesignId.value)
      if (!keepCurrent) {
        selectedDesignId.value = designs.value[0]!.id
        selectDesign(designs.value[0]!.id)
      }
    }
  } catch (e) {
    toast.add({ title: `デザイン取得失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    loadingDesigns.value = false
  }
}
function selectDesign(id: string) {
  const hit = designs.value.find((d) => d.id === id)
  if (hit) loadDesignIntoEditor(hit)
  else loadDesignIntoEditor({ id, name: "", label: { widthMm: 62, continuous: true, autoCut: true }, fontSizesMm: {}, rows: [] })
  // 一覧から選んだら保存済みの状態（id は変更できない）
  isDraft.value = false
}
function onDesignChange() {
  selectDesign(selectedDesignId.value)
}
// 2027-01-02: 「編集」モードを廃止したので、デザイン行に対する操作は ⋯ メニューに集約した。
// ・新規作成 / 複製 → 未保存の下書き（isDraft）として開く（id は自由に入力できる）
// ・名前を変更 → 確認モーダルで name だけ変えて保存
// ・削除 → 確認モーダル（danger）
function newDesign() {
  isDraft.value = true
  designId.value = ""
  designName.value = ""
  loadDesignIntoEditor({ id: "", name: "", label: { widthMm: 62, continuous: true, autoCut: true }, fontSizesMm: {}, rows: [] })
  selectedDesignId.value = ""
}
function duplicateDesign() {
  if (!designId.value.trim() || isDraft.value) return
  const base = designId.value.trim()
  let cand = `${base}-copy`
  let n = 2
  while (designs.value.some((d) => d.id === cand)) cand = `${base}-copy${n++}`
  designId.value = cand
  designName.value = `${designName.value || base} コピー`
  isDraft.value = true
  selectedDesignId.value = ""
  toast.add({ title: `「${cand}」として複製しました。内容を確認して保存してください`, color: 'success', duration: 5000 })
}
function discardDraft() {
  // 未保存の下書きを捨てて、保存済みの中に戻す
  isDraft.value = false
  if (selectedDesignId.value) selectDesign(selectedDesignId.value)
  else if (designs.value.length) {
    selectedDesignId.value = designs.value[0]!.id
    selectDesign(designs.value[0]!.id)
  } else {
    designId.value = ""
    designName.value = ""
  }
}
// ⋯ メニュー（A 対象バー）: デザイン「行」に対する操作。下書き中は 複製/名前を変更/削除 不可
// （型を明示しないと item ごとに属性が揃わないため union が崩れて UDropdownMenu の props に合わない）
const designMenu = computed<DropdownMenuItem[][]>(() => [
  [
    { label: "新規作成", icon: "i-lucide-file-plus", onSelect: () => newDesign() },
    { label: "複製", icon: "i-lucide-copy", disabled: isDraft.value || !designId.value, onSelect: () => duplicateDesign() },
  ],
  [
    { label: "名前を変更", icon: "i-lucide-text-cursor-input", disabled: isDraft.value || !designId.value, onSelect: () => openRename() },
    { label: "削除", icon: "i-lucide-trash-2", color: "error", disabled: isDraft.value || !designId.value, onSelect: () => openDelete() },
  ],
])
// 名前を変更（⋯ メニュー）: 今開いている券面の内容はそのまま、name だけ変えて保存する
const renameOpen = ref(false)
const renameValue = ref("")
function openRename() {
  renameValue.value = designName.value
  renameOpen.value = true
}
async function applyRename() {
  const name = renameValue.value.trim()
  if (!name) {
    toast.add({ title: "name（表示名）を入力してください", color: 'error', duration: 5000 })
    return
  }
  designName.value = name
  renameOpen.value = false
  await save()
}
// 保存前に、よくある不備を「人が分かる言葉」で指摘する（2027-01-02）。
// サーバ（hub）の validateDesign は rows[0] は field か text のどちらかが必要です、のような
// 開発者向けの文言をそのまま返すため、新規作成直後（ボックスを追加しただけで中身が空）に
// 利用者に意味が伝わらないトーストになっていた。ここでは問題のボックスを選択状態にして
// 場所も示す。サーバ側検証はそのまま残す（最終的な担保はサーバ）。
function checkDesignBeforeSave(): string | null {
  if (!designName.value.trim()) return "name（表示名）を入力してください"
  if (!rows.value.length) return "ボックスが 1 つもありません。「＋ テキスト」で券面に載せる項目や文字を置いてください"
  for (let i = 0; i < rows.value.length; i++) {
    const r = rows.value[i]!
    if (r.source === "field" && !r.field.trim()) {
      selectedIdx.value = i
      return `${i + 1} 番目のボックスに表示する項目が選ばれていません。右の「選択中の項目 — 詳細」で field キーを選ぶか、ボックスを削除してください`
    }
    if (r.source === "text" && r.text === "") {
      selectedIdx.value = i
      return `${i + 1} 番目のボックスに表示する文字が入力されていません。右の「選択中の項目 — 詳細」で固定文を入れるか、ボックスを削除してください`
    }
  }
  if (sizes.value.filter((s) => s.name && s.mm > 0).length === 0) {
    return "文字サイズが 1 つも定義されていません。「文字サイズ（名前 → mm）」で サイズを編集 → サイズ追加 から 6mm などを追加してください"
  }
  return null
}
async function save() {
  // 2027-01-02: 作成モードで id 未入力なら送信前に促す（API エラートーストより直接的）。
  if (!designId.value.trim()) {
    toast.add({ title: "id を入力してください（英数・-・_）", color: 'error', duration: 5000 })
    return
  }
  const problem = checkDesignBeforeSave()
  if (problem) {
    toast.add({ title: `保存できません: ${problem}`, color: 'error', duration: 9000 })
    return
  }
  busySave.value = true
  const savedId = designId.value.trim()
  const wasDraft = isDraft.value
  try {
    const res = await $fetch<{ result?: string }>("/api/designs", { method: "POST", body: { design: collectDesign() } })
    toast.add({ title: `保存しました（designs タブ・${res.result ?? ""}）`, color: 'success', duration: 4000 })
    // 2027-01-02: 保存しても編集中の券面を表示し続ける（従来は一覧先頭のデザインへ切り替わり、
    // 編集の途中で保存すると券面が突然差し替わって見えていた）。一覧だけ更新する。
    await loadDesigns({ keep: true })
    selectedDesignId.value = savedId
    // 下書き（新規作成・複製）は保存で実在するデザインになるので id 編集を閉じる
    if (wasDraft) isDraft.value = false
  } catch (e) {
    toast.add({ title: `保存失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    busySave.value = false
  }
}
// 削除は ⋯ メニュー経由の確認モーダル（目に触れさせない方針は維持）
const deleteOpen = ref(false)
function openDelete() {
  if (!designId.value.trim() || isDraft.value) return
  deleteOpen.value = true
}
async function delDesign() {
  const id = designId.value.trim()
  if (!id) { toast.add({ title: "削除するデザインを選択してください", color: 'error', duration: 7000 }); return }
  busyDelete.value = true
  try {
    await $fetch("/api/designs?id=" + encodeURIComponent(id), { method: "DELETE" })
    toast.add({ title: "削除しました", color: 'success', duration: 4000 })
    deleteOpen.value = false
    await loadDesigns()
  } catch (e) {
    toast.add({ title: `削除失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    busyDelete.value = false
  }
}
async function loadEvents() {
  loadingEvents.value = true
  try {
    const res = await $fetch<{ entries?: CatalogEntry[] }>("/api/catalog")
    catalogEvents.value = res.entries ?? []
    // 2027-01-02: 成功時の「イベント: N 件」トーストは廃止（Info 相当）
    await loadMappingCols()
  } catch (e) {
    toast.add({ title: `catalog 読み込み失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    loadingEvents.value = false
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
// テスト印刷（2027-01-02: 印刷を 1 块に）: ボタン → 確認モーダルで対象イベントを選ぶ → job 投入。
// 従来はヘッダーのボタン（即投入）と aside 最下段のセレクト（対象選択）に分かれていた。
const testOpen = ref(false)
function openTestPrint() {
  if (!rows.value.length) {
    toast.add({ title: "ボックスが 1 つもありません。券面に何も無い状態で印刷しません", color: 'error', duration: 7000 })
    return
  }
  testOpen.value = true
}
async function testPrint() {
  const ev = selectedEvent.value
  if (!ev) { toast.add({ title: "対象イベントを選択してください", color: 'error', duration: 7000 }); return }
  busyTest.value = true
  try {
    const res = await $fetch<{ job?: { id: string } }>("/api/designs/test", { method: "POST", body: { eventId: ev, design: collectDesign() } })
    toast.add({ title: `テスト job を投入しました（job ${res.job?.id ? res.job.id.slice(0, 8) : "?"}）`, color: 'success', duration: 4000 })
    testOpen.value = false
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
// ドラッグは Pointer Events（pointerdown/move/up）: マウスとタッチ（スマホ）の両方に対応。
// 旧 mousedown 系だとスマホで発火せずドラッグ不可だった（2027-01-01 修正）。
// pointercancel も onUp で後始末（ドラッグ状態・スケール凍結の解除）する。
onMounted(() => {
  document.addEventListener("pointerdown", onDown)
  document.addEventListener("pointermove", onMove)
  document.addEventListener("pointerup", onUp)
  document.addEventListener("pointercancel", onUp)
  document.addEventListener("keydown", onKeydown)
  window.addEventListener("resize", onResize)
  void loadDesigns()
  void loadEvents()
  onResize() // isNarrow の初期化（狭い画面ではレイアウトが変わる）
})
onUnmounted(() => {
  document.removeEventListener("pointerdown", onDown)
  document.removeEventListener("pointermove", onMove)
  document.removeEventListener("pointerup", onUp)
  document.removeEventListener("pointercancel", onUp)
  document.removeEventListener("keydown", onKeydown)
  window.removeEventListener("resize", onResize)
})
</script>

<template>
  <div class="designerWrap">
    <!-- header: id/name＋保存＋テスト印刷
         2026-12-31: Nuxt UI ネイティブ化（UFormField/UInput・UButton の loading・セマンティックカラー） -->
    <!-- 2027-01-01: タイトルをアプリバー（#page-title）へ Teleport（DESIGNER — 券面デザイン →
         券面デザイン）。ヘッダー行は id/name＋保存＋テスト印刷などの主操作のみ残す。 -->
    <ClientOnly><Teleport to="#page-title">
      <h1 class="truncate text-sm font-semibold text-highlighted">券面デザイン</h1>
    </Teleport></ClientOnly>
    <!-- 2027-01-02: ヘッダーを 3 段に分離（ユーザーと合意した方針）。
         従来は flex-wrap の 1 行（.hdr）に「デザインを選ぶ／行を管理する／券面を編集する／
         印刷する」の 4 対象が同じ重みで並び、狭い画面で折り返していた。
         A 対象バー = デザインを選ぶ（セレクト）＋その行の所有操作（⋯: 複製・名前を変更・削除）
         B 編集バー = 券面を変える操作（戻す・追加・保存）
         C 印刷     = aside 上部の「印刷」ブロック（テスト印刷ボタン → モーダルで対象イベント選択）
         編集モード（view/edit/new）は廃止し、開いたらすぐ編集できる。id は下書き（新規・複製）の時だけ入力。 -->
    <div class="objBar">
      <UFormField label="デザイン" class="objSel">
        <div class="flex items-center gap-2">
          <USelect v-model="selectedDesignId" :items="designItems" class="w-44" @update:modelValue="onDesignChange" />
          <!-- 2027-01-02: 一覧（designs / catalog）の読み込み中表示。Success トーストを廃止したので
               「何も起きない」に見えないようここに置く -->
          <span v-if="loadingLists" class="flex items-center gap-1 text-[11px] text-muted">
            <UIcon name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
            一覧を読み込んでいます…
          </span>
        </div>
      </UFormField>
      <UFormField v-if="isDraft" label="id（英数・-・_）" class="objId">
        <UInput v-model="designId" placeholder="新しい id を入力" class="w-[150px]" />
      </UFormField>
      <UFormField v-else label="id" class="objId">
        <div class="flex h-9 items-center text-sm font-semibold text-highlighted">{{ designId || "—" }}</div>
      </UFormField>
      <UFormField label="name" class="objName">
        <div class="flex h-9 items-center text-sm truncate">{{ designName || "—" }}</div>
      </UFormField>
      <div class="objActions">
        <UButton v-if="isDraft" variant="ghost" color="neutral" @click="discardDraft">下書きを破棄</UButton>
        <UDropdownMenu :items="designMenu">
          <UButton variant="outline" color="neutral" icon="i-lucide-ellipsis" aria-label="デザインの一覧操作" />
        </UDropdownMenu>
      </div>
    </div>
    <!-- B: 編集バー（券面を変える操作）。undo/redo はキーボードだけだとスマホで使えなかった
         （ドラッグは Pointer Events でタッチ対応済み）。戻せる／やり直せる件数で disabled にする。
         狭い画面では下に固定する（.editBar の @media、親指圏内に主操作を残すため）。 -->
    <div class="editBar">
      <div class="editGroup">
        <UButton
          variant="outline"
          color="neutral"
          icon="i-lucide-undo-2"
          aria-label="元に戻す"
          title="元に戻す（Ctrl+Z）"
          :disabled="!undoStack.length"
          @click="doUndo"
        />
        <UButton
          variant="outline"
          color="neutral"
          icon="i-lucide-redo-2"
          aria-label="やり直し"
          title="やり直し（Ctrl+Shift+Z）"
          :disabled="!redoStack.length"
          @click="doRedo"
        />
      </div>
      <span class="barSep" aria-hidden="true" />
      <div class="editGroup">
        <UButton size="sm" variant="outline" color="neutral" @click="addRow">＋ テキスト</UButton>
        <UButton size="sm" variant="outline" color="neutral" @click="addLine">＋ 線</UButton>
        <UButton size="sm" variant="outline" color="neutral" @click="addBox">＋ 枠</UButton>
      </div>
      <span class="barSep" aria-hidden="true" />
      <div class="editGroup">
        <UButton :loading="busySave" @click="save">{{ busySave ? "処理中…" : isDraft ? "作成" : "保存" }}</UButton>
      </div>
    </div>
      <!-- 保管ノートは ?（ヘルプ）へ退避（2026-12-30・コンテンツ集中）: 普段はヘッダーに出さない
           2027-01-01: ? をアプリバー（レイアウトの #page-actions）へ Teleport。
           保存・テスト印刷などの主操作はこの行に残す（ページ主語の操作のため）。 -->
      <ClientOnly><Teleport to="#page-actions">
        <UButton
          variant="ghost"
          color="neutral"
          size="xs"
          :aria-expanded="helpOpen"
          title="使い方の説明"
          @click="helpOpen = true"
        >?</UButton>
      </Teleport></ClientOnly>
    <!-- ? ヘルプ（2027-01-01: インラインパネル → UModal・他ページと同じ流儀）。
         ? は恒常トリガー（designer は ⋯ を持たない）・⋯ と役割が異なるため統合しない。 -->
    <UModal v-model:open="helpOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">使い方の説明</h3>
          </template>
          <p class="text-sm font-semibold text-highlighted">券面デザインの作成・編集</p>
          <p class="mt-2 text-sm text-muted">
            上から順に <strong>デザインを選ぶ</strong> → <strong>編集バーで追加・保存</strong> → <strong>印刷</strong> です。テキスト（ボックス）や線・矩形をドラッグで配置して券面を作成します。グリッド吸着で位置をそろえられます。「テスト印刷」で実際の印刷物を確認し、「保存」でデザイン一覧（designs タブ）に保管します。受付で使うデザインは MAPPER のイベント設定（各名簿の「設定」タブ）で選びます。
          </p>
          <p class="mt-2 text-sm text-muted">
            デザイン行そのものへの操作（<strong>新規作成／複製／名前を変更／削除</strong>）は、セレクトの右の <strong>⋯</strong> にまとめてあります。
          </p>
          <!-- 2027-01-02: undo/redo のトーストを廃止したため、入口の案内をここに移す。
               キーボードが無い端末（スマホ・タブレット）用に編集バーの ↩︎ ↪︎ ボタンでも戻せる -->
          <p class="mt-2 text-sm text-muted">
            元に戻す／やり直しは 編集バーの <strong>↩︎ ↪︎</strong> ボタン、キーボードなら <strong>Ctrl+Z</strong> / <strong>Ctrl+Shift+Z</strong>（または Ctrl+Y）です。
          </p>
          <template #footer>
            <div class="flex justify-end">
              <UButton @click="helpOpen = false">閉じる</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>

    <!-- 2027-01-02: ⋯ メニューの操作（名前を変更・削除）は確認モーダル経由。
         削除は以前から「目に触れさせない」方針だったので同じ隐蔽レベルを維持する。 -->
    <UModal v-model:open="renameOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">デザイン名を変更</h3>
          </template>
          <p class="text-sm text-muted">id（{{ designId }}）は変えません。一覧と受付で表示される名前だけを変更します。</p>
          <UFormField label="name（表示名）" class="mt-3">
            <UInput v-model="renameValue" placeholder="デフォルト券面" />
          </UFormField>
          <template #footer>
            <div class="flex justify-end gap-2">
              <UButton variant="ghost" color="neutral" @click="renameOpen = false">キャンセル</UButton>
              <UButton @click="applyRename">保存</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>
    <UModal v-model:open="deleteOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">デザインを削除</h3>
          </template>
          <p class="text-sm">
            <strong>{{ designId }}</strong>（{{ designName || "名前なし" }}）を一覧から削除します。
          </p>
          <p class="mt-2 text-sm text-muted">受付でこのデザインを使っている名簿があると印刷できなくなります。</p>
          <template #footer>
            <div class="flex justify-end gap-2">
              <UButton variant="ghost" color="neutral" @click="deleteOpen = false">キャンセル</UButton>
              <UButton color="error" :loading="busyDelete" @click="delDesign">{{ busyDelete ? "処理中…" : "削除する" }}</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>
    <!-- テスト印刷: 印刷するデータ（対象イベント）をここで選んでから投入する -->
    <UModal v-model:open="testOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">テスト印刷</h3>
          </template>
          <p class="text-sm text-muted">現在の券面（{{ designId || "未保存" }}）を、選んだイベントのサンプル値で刷ります。</p>
          <UFormField label="対象イベント" class="mt-3">
            <USelect v-model="selectedEvent" :items="eventItems" placeholder="イベントを選択" @update:modelValue="loadMappingCols" />
          </UFormField>
          <template #footer>
            <div class="flex justify-end gap-2">
              <UButton variant="ghost" color="neutral" @click="testOpen = false">キャンセル</UButton>
              <UButton :loading="busyTest" @click="testPrint">{{ busyTest ? "処理中…" : "印刷する" }}</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>

    <div class="layout">
      <!-- 左: キャンバス（券面プレビュー＋ドラッグ配置）
           券面 artwork（.ticket/.tbox/.tgraphic の色）はミラーのまま据え置き（2026-12-31 変換規約） -->
      <div v-show="canvasVisible" class="canvas" :class="{ compact: isNarrow && detailOpen }">
        <div class="secLabel">プレビュー<span v-if="!isNarrow">（ボックスをドラッグで配置・重なりは同一点を再クリックで奥の対象へ・approximate）</span></div>
        <div class="canvasBar">
          <!-- 2027-01-01: ネイティブ checkbox → UCheckbox（bar は flex なので横並びのまま）
               2027-01-02: 狭い画面ではラベルを短縮（1 行に収め、券面の縦予算を削らない） -->
          <UCheckbox v-model="gridSnap" :label="isNarrow ? '吸着' : 'グリッド吸着'" />
          <!-- 2026-12-31: USelect 化（onGridStepChange は point-in-time の hub ミラー＝順序不問） -->
          <USelect v-model="gridStep" :items="gridStepItems" class="w-15" @update:modelValue="onGridStepChange" />
          <span v-if="!isNarrow" class="muted">mm グリッド</span>
          <span v-if="!isNarrow" class="muted">表示倍率</span>
          <UButton size="sm" variant="outline" color="neutral" :disabled="fitWidth" @click="zoomOut">−</UButton>
          <span class="muted">{{ zoomLabel }}</span>
          <UButton size="sm" variant="outline" color="neutral" :disabled="fitWidth" @click="zoomIn">＋</UButton>
          <UCheckbox v-model="fitWidth" :label="isNarrow ? '横幅 fit' : '横幅に fit'" />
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
          <!-- 2027-01-01: ネイティブ checkbox → UCheckbox -->
          <UCheckbox v-model="continuous" label="連続用紙" />
          <UCheckbox v-model="autoCut" label="自動カット" />
          <div>
            <UFormField label="印刷方向">
              <USelect v-model="orientation" :items="orientationItems" class="min-w-35" />
            </UFormField>
          </div>
        </div>

        <!-- 2027-01-02: 印刷を 1 块に（従来はヘッダーのボタンと aside 最下段のセレクトに割れていた）。
             ボタンで確認モーダルを開き、対象イベントを選んでから job を投入する（誤印刷防止）。 -->
        <div class="secLabel">印刷</div>
        <UButton variant="outline" color="neutral" icon="i-lucide-printer" @click="openTestPrint">テスト印刷</UButton>
        <p class="muted testNote">現在の券面をサンプル値で試刷りします。RUNNER が接続っていれば印刷されます。</p>

        <div class="secLabel">文字サイズ（名前 → mm）</div>
        <!-- 概要（読み取り専用）は常時表示・編集パネルは既定非表示でトグルから表示
             2027-01-01: ネイティブ input → UInput（ハンドラは値受け方式へ変更済み・同期機構は不要） -->
        <div v-show="!sizePanelOpen" class="muted">{{ sizeSummaryText }}</div>
        <div v-show="sizePanelOpen">
          <div v-for="(s, i) in sizes" :key="i" class="sizeRow">
            <UInput :model-value="s.name" placeholder="名前" class="flex-1" @update:model-value="onSizeName($event, i)" />
            <UInput type="number" :model-value="s.mm" class="w-20" @update:model-value="onSizeMm($event, i)" />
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
        <!-- 2027-01-02: 追加（＋テキスト／＋線／＋枠）は編集バーへ集約したので、ここは削除操作のみ -->
        <div class="btnRow">
          <UButton size="sm" color="error" variant="outline" class="justify-center" :disabled="selectedIdx === null" @click="delRow">選択を削除</UButton>
        </div>

        <!-- 詳細パネル: 2027-01-01 Nuxt UI 化（USelect/UInput/UCheckbox の controlled バインディング）。
             外部変更（選択切替・ドラッグ終了・Undo/Redo・読込）は selRow の reactive 再評価で
             自動反映される（旧 syncPanels の役割は不要）。size の「既定」はセンチネル SIZE_BASE。
             2027-01-02: 狭い画面では .detailHost が下部の半透明シート（.detailSheet）になる。
             券面は上部に sticky で固定したまま値だけ触れるようにするためで、マークは共通・class 切替のみ。 -->
        <!-- 狭い画面の詳細シートは .detailHost 自体がオーバーレイ。外側を覆う膜は置かない
             （券面の部品をタップして別の部品の値へ切り替える操作を邪魔するため・2027-01-02） -->
        <div v-if="selRow || selG" class="detailHost" :class="{ detailSheet: isNarrow, open: detailOpen }">
          <div class="detailHead">
            <span class="secLabel secInline">{{ selG ? "選択中の graphic — 詳細" : "選択中の項目 — 詳細" }}</span>
            <span v-if="isNarrow" class="detailHeadActions">
              <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-undo-2" aria-label="元に戻す" title="元に戻す" :disabled="!undoStack.length" @click="doUndo" />
              <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-redo-2" aria-label="やり直し" title="やり直し" :disabled="!redoStack.length" @click="doRedo" />
              <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-x" aria-label="詳細を閉じる" @click="closeDetail" />
            </span>
          </div>
         <div v-if="selRow" class="detailPanel">
          <div class="detailGroup">
            <div>
              <label class="lbl">ソース</label>
              <USelect :model-value="selRow.source" :items="sourceItems" class="w-full" @update:model-value="onSourceChange" />
            </div>
            <div v-show="isFieldSrc">
              <label class="lbl">field キー</label>
              <UInput :model-value="selRow.field" placeholder="field キー" list="fieldKeys" class="w-full" @update:model-value="onFieldKey" />
            </div>
            <div v-show="!isFieldSrc">
              <label class="lbl">固定文</label>
              <UInput :model-value="selRow.text" placeholder="固定文" class="w-full" @update:model-value="onFixedText" />
            </div>
            <div v-show="isFieldSrc">
              <label class="lbl">prefix</label>
              <UInput :model-value="selRow.prefix" placeholder="prefix" class="w-full" @update:model-value="onPrefix" />
            </div>
            <div v-show="isFieldSrc">
              <label class="lbl">format</label>
              <UInput :model-value="selRow.format" placeholder="format（例 hh:mm）" class="w-full" @update:model-value="onFormat" />
            </div>
          </div>
          <div class="detailGroup">
            <div>
              <label class="lbl">サイズ</label>
              <USelect :model-value="selRow.size || SIZE_BASE" :items="sizeSelectItems" class="w-full" @update:model-value="onSizeSel" />
            </div>
            <UCheckbox :model-value="!!selRow.bold" label="太字" @update:model-value="onBold" />
            <UCheckbox :model-value="!!selRow.italic" label="斜体" @update:model-value="onItalic" />
            <UCheckbox :model-value="!!selRow.underline" label="下線" @update:model-value="onUnderline" />
          </div>
          <div class="detailGroup">
            <div>
              <label class="lbl">x (mm)</label>
              <UInput type="number" step="0.5" :model-value="selRow.xMm" class="w-20" @update:model-value="onX" />
            </div>
            <div>
              <label class="lbl">y (mm)</label>
              <UInput type="number" step="0.5" :model-value="selRow.yMm" class="w-20" @update:model-value="onY" />
            </div>
            <div>
              <label class="lbl">幅モード</label>
              <USelect :model-value="selRow.wMode || 'roll'" :items="wModeItems" class="w-full" @update:model-value="onWMode" />
            </div>
            <div>
              <label class="lbl">幅 (mm)</label>
              <UInput type="number" step="0.5" :model-value="selRow.wMode === 'mm' ? String(selRow.wMm ?? '') : ''" :disabled="selRow.wMode !== 'mm'" class="w-20" @update:model-value="onWMm" />
            </div>
            <div>
              <label class="lbl">寄せ</label>
              <USelect :model-value="selRow.align || 'left'" :items="alignItems" class="w-full" @update:model-value="onAlign" />
            </div>
          </div>
        </div>

        <div class="secLabel">グラフィック（線／枠）— 区切り線・枠・角丸（実印刷は P4 でラスタ描画）</div>
        <!-- 2027-01-02: ＋線／＋枠は編集バーへ集約したので、ここは削除操作のみ -->
        <div class="btnRow">
          <UButton size="sm" color="error" variant="outline" class="justify-center" :disabled="selectedGIdx === null" @click="delGraphic">選択を削除</UButton>
        </div>
        <div class="boxList">
          <div v-for="(g, gi) in graphics" :key="'g' + gi" class="boxItem" :class="{ selRow: selectedGIdx === gi }" @click="selectGraphic(gi)">
            <span class="num">#{{ gi + 1 }}</span>
            <span class="txt">{{ graphicSummary(g) }}</span>
          </div>
        </div>
        <!-- graphic 詳細も同様: 2027-01-01 Nuxt UI 化（selRow 詳細と同じ controlled バインディング）。
             見出しは上の .detailHead が兼務（狭い画面ではシートヘッダーになる） -->
        <div v-if="selG" class="detailPanel">
          <div class="detailGroup">
            <div>
              <label class="lbl">x (mm)</label>
              <UInput type="number" step="0.5" :model-value="selG.xMm" class="w-20" @update:model-value="onGdX" />
            </div>
            <div>
              <label class="lbl">y (mm)</label>
              <UInput type="number" step="0.5" :model-value="selG.yMm" class="w-20" @update:model-value="onGdY" />
            </div>
            <div>
              <label class="lbl">幅／長さ (mm)</label>
              <UInput type="number" step="0.5" :model-value="selG.widthMm" class="w-20" @update:model-value="onGdW" />
            </div>
            <div v-show="selG.kind === 'box'">
              <label class="lbl">高さ (mm)</label>
              <UInput type="number" step="0.5" :model-value="selG.heightMm" class="w-20" @update:model-value="onGdH" />
            </div>
            <div>
              <label class="lbl">太さ (mm)</label>
              <UInput type="number" step="0.1" :model-value="selG.thicknessMm" class="w-20" @update:model-value="onGdT" />
            </div>
            <div v-show="selG.kind === 'box'">
              <label class="lbl">角丸 (mm)</label>
              <UInput type="number" step="0.5" :model-value="selG.cornerRadiusMm" class="w-20" @update:model-value="onGdR" />
            </div>
          </div>
        </div>
        </div><!-- /detailHost -->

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

/* A 対象バー（2027-01-02: .hdr の 4 対象混在を分離。「選ぶ／所有する」だけ）
   2026-12-31 の面・枠はトークンのまま引き継ぎ。flex-wrap は最後の手段にしない（要素 3〜4 個）。 */
.objBar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; background: var(--ui-bg-elevated); border: 1px solid var(--ui-border); border-radius: 8px; padding: 12px 16px; margin-bottom: 8px; }
.objActions { margin-left: auto; display: flex; align-items: center; gap: 8px; }
/* B 編集バー（戻す・追加・保存）。狭い画面では下に固定して親指圏内に置く */
.editBar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; background: var(--ui-bg-elevated); border: 1px solid var(--ui-border); border-radius: 8px; padding: 8px 16px; margin-bottom: 12px; }
.editGroup { display: flex; align-items: center; gap: 6px; }
.barSep { width: 1px; align-self: stretch; background: var(--ui-border-muted); }
@media (max-width: 980px) {
  .editBar { position: sticky; bottom: 0; z-index: 20; border-radius: 8px 8px 0 0; box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.08); }
}

/* 2カラム（狭い画面では縦積み・hub の @media 980px ミラー） */
.layout { display: flex; align-items: stretch; gap: 16px; }
.canvas { flex: 1 1 0; min-width: 0; background: var(--ui-bg-elevated); border: 1px solid var(--ui-border); border-radius: 8px; padding: 16px; }
.aside { flex: 0 0 auto; width: 430px; background: var(--ui-bg-elevated); border: 1px solid var(--ui-border); border-radius: 8px; padding: 16px; }
@media (max-width: 980px) { .layout { flex-direction: column; } .aside { width: 100%; } }

/* ---- 狭い画面（スマホ）向けの重ね方（2027-01-02） ----
   不満の三点への対応:
   1) カード内の折り返しが中途半端 → flex-wrap をやめて列数を固定（objBar は 2 列グリッド、
      設定欄・詳細欄は 2 列固定）。折返す位置を設計側で決める
   2) 縦に長くなる → プレビュー（キャンバス）を上に sticky 固定。下はそのままスクロール
   3) 詳細を編集するときに券面が見えない → 詳細を下部の半透明シート（オーバーレイ）へ。
      券面が見えたまま値を触れる（スワイプでなく × で閉じる。undo/redo はシート内にある） */
@media (max-width: 980px) {
  .objBar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "sel act" "id name";
    align-items: end;
    gap: 8px;
    padding: 10px 12px;
  }
  .objBar .objSel { grid-area: sel; min-width: 0; }
  /* 2列目に来るセレクトは列いっぱいまで伸ばす（w-44 は PC 側の自然幅として維持） */
  .objBar .objSel .flex { width: 100%; }
  .objBar .objSel .flex > div:first-child { width: 100%; }
  .objBar .objId { grid-area: id; min-width: 0; }
  .objBar .objName { grid-area: name; min-width: 0; }
  .objActions { grid-area: act; margin-left: 0; }
  /* 編集バー: 横スクロールは出さない（スクロールバーが常時見える）。グループの境界で
     きれいに折り返し、バー内のボタンは折不さない */
  .editBar { flex-wrap: wrap; row-gap: 6px; padding: 6px 10px; }
  .editBar .barSep { display: none; }
  .editBar .editGroup:last-child { margin-left: auto; }
  /* プレビューを上固定。券面が画面から消えないようにする（横幅 fit は autoFitCheck が担う） */
  .canvas { position: sticky; top: 0; z-index: 15; padding: 12px; }
  .canvas .canvasBar { flex-wrap: wrap; row-gap: 4px; }
  /* 項目自体を縮ませない（縮むとラベルが1文字ずつ縦に折れて高さだけ稼ぐ最悪の形になる） */
  .canvas .canvasBar > * { flex: none; white-space: nowrap; }
  /* 詳細シートが開いている間、プレビューは縮んで残る（券面を見ながら値を触れる） */
  .canvas.compact { padding: 8px 12px; }
  .canvas.compact .totalH, .canvas.compact .secLabel { display: none; }
  .canvas.compact .selLine { margin-bottom: 4px; }
  /* 編集バーのボタン内テキストは折不さない（「＋ テキスト」が 2 行になってバーが縦長になる） */
  .editBar button { white-space: nowrap; }
  .editBar .editGroup { flex: none; }
  /* 設定欄・詳細欄は 2 列固定（flex-wrap の中途半端な折り返しを廃止） */
  .rowGrid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: end; }
  .detailGroup { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  /* 詳細シート: 半透明で券面を透かす。editBar（sticky bottom）より上に置く */
  .detailHost.detailSheet {
    position: fixed;
    left: 0; right: 0; bottom: 0;
    z-index: 40;
    max-height: 46vh;
    overflow: auto;
    padding: 6px 14px calc(14px + env(safe-area-inset-bottom));
    background: color-mix(in srgb, var(--ui-bg-elevated) 86%, transparent);
    -webkit-backdrop-filter: blur(4px);
    backdrop-filter: blur(4px);
    border-top: 1px solid var(--ui-border);
    border-radius: 12px 12px 0 0;
    box-shadow: 0 -6px 20px rgba(0, 0, 0, 0.18);
  }
  .detailHost.detailSheet:not(.open) { display: none; }
  .detailHost.detailSheet .detailHead {
    position: sticky; top: 0;
    z-index: 2;
    background: color-mix(in srgb, var(--ui-bg-elevated) 86%, transparent);
    -webkit-backdrop-filter: blur(4px);
    backdrop-filter: blur(4px);
    padding-top: 4px;
    /* 入力欄がこの帯の下を潜るように、下にも余白を持たせる（× が常に見える） */
    padding-bottom: 6px;
    margin-bottom: -6px;
  }
  .detailHost.detailSheet .detailPanel { border: none; padding: 0; }
}

.secLabel { font-size: 13px; font-weight: 700; color: var(--ui-text-highlighted); margin: 14px 0 8px; border-bottom: 1px solid var(--ui-border-muted); padding-bottom: 4px; }
.lbl { display: block; margin-bottom: 4px; font-weight: 600; font-size: 12px; }
.muted { color: var(--ui-text-muted); font-size: 11px; }

/* 2027-01-01: ネイティブ input/select を廃止（詳細パネル・サイズ欄とも UInput/USelect 化）。
   旧 input,select/.selW/.inpW/.numSm ルールは未使用のため削除。
   .numInput は UInput の root（幅 84px）に付与して維持。 */
.numInput { width: 84px; }

/* 2026-12-31: .btn/.btn-primary/.btn-danger/.btnSmall は UButton へ置換したため削除
   （danger は color="error" variant="outline"・spinner は UButton の :loading へ） */

/* 2027-01-01: .chk（ネイティブ checkbox ラベル）は UCheckbox 化のため削除 */
.rowGrid { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-bottom: 8px; }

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
/* 詳細パネルの見出し（2027-01-02: 狭い画面ではシートのヘッダーも兼ねる） */
.detailHead { display: flex; align-items: center; gap: 8px; }
.detailHead .secInline { flex: 1; margin: 14px 0 8px; }
.detailHeadActions { display: flex; align-items: center; gap: 4px; margin-left: auto; }
/* 2027-01-01: 幅指定は UInput/USelect の class（w-full/w-20）へ移行済みでこのルールは不要 */
.btnRow { display: flex; gap: 8px; margin-bottom: 8px; }
.btnRow button { flex: 1; } /* UButton の root <button> にも一致（2026-12-31） */

/* 文字サイズ: 操作行は gap 10px・flex:1 なし＝自然幅（折叠＋操作行のレイアウト規約）
   2026-12-31: UButton 化しても .sizeBtnRow button は <button> 要素に一致し自然幅を維持 */
/* 2027-01-01: .sizeName/.sizeMm は UInput の class（flex-1/w-20）へ移行済みで削除 */
.sizeRow { display: flex; gap: 8px; margin-bottom: 8px; }
.sizeBtnRow { display: flex; gap: 10px; margin: 10px 0; }
.sizeBtnRow button { flex: 0 0 auto; } /* 縦積み化・flex:1 付与は行わない（過去事故の再発防止） */

/* キャンバスバー・選択メッセージ行（行数固定・常時領域予約） */
.canvasBar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 10px; }
.selLine { display: block; min-height: 1.6em; line-height: 1.6em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin: 2px 0 6px; }

/* 券面キャンバス（hub の .ticketWrap/.ticket/.tbox/.tgraphic ミラー）
   2026-12-31: 券面 artwork・選択ハイライトの色はミラーのまま据え置き（変換規約: プレビューの
   artwork は app chrome に影響しないため置換しない） */
.ticketWrap { overflow: auto; max-width: 100%; padding: 6px 0; }
/* box-sizing: content-box を明示（hub ミラー）。Tailwind preflight の border-box が
   券面の内容領域を枠分（4px）狭くし、線・矩形が右端ではみ出していた（2027-01-01 修正）。
   幅は wMm×scale＝内容幅として扱い、枠は外側に追加される hub と同じ geometry にする。 */
/* color: #222 を明示。券面は background:#fff 固定のため、アプリのセマンティック
   色（ダークモードでは薄い文字色）を継承すると白地に薄い文字になる（2027-01-01 修正）。
   線・枠（#222/#333）と同じ artwork 固定色で統一する。 */
.ticket { position: relative; box-sizing: content-box; border: 2px solid #333; background: #fff; color: #222; }
.tbox { position: absolute; white-space: nowrap; border: 1px solid transparent; cursor: grab; user-select: none; box-sizing: border-box; padding: 0 4px; background: transparent; touch-action: none; }
.tgraphic { position: absolute; box-sizing: border-box; cursor: grab; user-select: none; touch-action: none; }
.tgraphic.sel { outline: 1px dashed #2563eb; }
.tgraphic:active { cursor: grabbing; }
.ghandle { position: absolute; display: block; right: -7px; bottom: -7px; width: 12px; height: 12px; background: #2563eb; border: 1px solid #fff; border-radius: 50%; cursor: nwse-resize; z-index: 5; }
/* タッチ端末（hover: none）ではハンドルを拡大（2027-01-01: スマホでサイズ変更不可の対策）。
   12px は指では掴めず、命中が graphic 本体（＝移動ドラッグ）に流れていた。
   選択中のみ表示（v-if）なので、先に 1 タップで選択してからハンドルを掴む運用。 */
@media (hover: none) {
  .ghandle { width: 30px; height: 30px; right: -15px; bottom: -15px; }
}
/* 選択ハイライトは半透明に（重なり時に下のテキストが透けて見える） */
.tbox.sel { border: 1px solid #2563eb; background: rgba(37, 99, 235, 0.15); }
.tbox:active { cursor: grabbing; }
.totalH { font-size: 12px; font-weight: 600; margin-top: 10px; color: var(--ui-text-highlighted); }
.testNote { margin-top: 8px; }
</style>