<script setup lang="ts">
// 受付（当日受付コンソール・ENROLL から進化・2026-12-28）: 2 タブ制。
// - 「探して印刷」: 事前申込済み（または既に受付済み）の参加者を 受付番号・氏名・所属 で
//   特定して印刷する。番号入力／typeahead 検索／カテゴリチップ（filterColumns）／印刷済み
//   バッジ付きで、結果はタップして印刷（checkin）。スマホ入力が遅い事情に合わせ、
//   「打つ」より「タップで選ぶ」を優先し、カテゴリチップで選択肢を絞る（多すぎ対策）。
// - 「新規登録」: 既存 ENROLL フロー（動的管理フォーム → hub 自動採番 → 名簿行追加 → 印刷キュー）。
// 認証（テナント会員）と membership は middleware が担保。状態メッセージは共有トースト。
interface CatalogEntry { eventCode: string; title: string; spreadsheetId: string }
interface SheetHeaders { sheet: string; headers: string[] }
interface Mapping { numberColumn?: string; sheetName?: string }
interface SearchMatch { number: string; fields: Record<string, string> }
// グループメンバー（/api/group の返却: 番号＋券面フィールド＋印刷済み状態・2026-12-29）
interface GroupMember { number: string; fields: Record<string, string>; printed: boolean }
interface Categories { columns: string[]; values: Record<string, string[]> }

const catalogEntries = ref<CatalogEntry[]>([])
const loadingList = ref(false)
const loadingForm = ref(false)
const submitting = ref(false)
const toast = useToast()

const selectedEvent = ref('')
// 選択中イベントの目標名簿シート（catalog 行の spreadsheet_id から決める）
const targetSheetId = computed(
  () => catalogEntries.value.find((e) => e.eventCode === selectedEvent.value)?.spreadsheetId.trim() ?? '',
)
const currentHeaders = ref<string[]>([])
const numberColumn = ref('')
const formValues = ref<Record<string, string>>({})
const windowNo = ref('')

// 窓口（counter）の永続化（2026-12-29）: 端末単位（localStorage）に保存し、次回以降は remembered。
// 受付タブレット/PC は窓口単位で運用するため端末単位が適切。実名は出さない・長くしない（券面の判別性）。
const WINDOW_STORAGE_KEY = 'vms-window'
function loadWindow() {
  try {
    const saved = localStorage.getItem(WINDOW_STORAGE_KEY)
    if (saved !== null && saved !== '') windowNo.value = saved
  } catch {
    /* localStorage 不可（SSR・プライバシーモード等）は無視 */
  }
}
function saveWindow() {
  try {
    localStorage.setItem(WINDOW_STORAGE_KEY, windowNo.value.trim())
  } catch {
    /* 無視 */
  }
}
// 変更時に自動保存（端末単位で永続・一度設定すれば再入力不要）
watch(windowNo, () => saveWindow())

// イベント選択の永続化（2026-12-30・受付開始フロー刷新）: 端末単位（localStorage）に
// 前回開始したイベントを remembered。再表示時は「イベント選択済みの状態」で受付画面を開く。
// 変更は ⋯ → イベントを変更（2027-01-01: 選択モーダル。確定まで受付中のイベントは不変）。
const EVENT_STORAGE_KEY = 'vms-event'
function loadSavedEvent(): string {
  try {
    return localStorage.getItem(EVENT_STORAGE_KEY) ?? ''
  } catch {
    return '' // localStorage 不可（SSR・プライバシーモード等）は無視
  }
}
function saveEvent(code: string) {
  try {
    localStorage.setItem(EVENT_STORAGE_KEY, code)
  } catch {
    /* 無視 */
  }
}

// 選択モーダルでイベントをタップ → 受付開始（窓口は「始める前に一度だけ設定する」
// 位置づけのため、未設定なら開始をブロックして窓口設定モーダルを重ねて開く・2027-01-01。
// 窓口はイベントに紐づかない端末設定のため、設定後はこのモーダルで選び直せる）。
function onEventPick(code: string) {
  if (!windowNo.value.trim()) {
    toast.add({ title: '先に窓口を設定してください（一度で十分・端末に保存されます）', color: 'error', duration: 7000 })
    windowSettingsOpen.value = true
    return
  }
  selectedEvent.value = code
  saveEvent(code)
  eventPickerOpen.value = false
}

// 「イベントを変更」（2027-01-01: 画面置き換え → モーダル）。
// 選んで確定するまで受付中のイベントはそのまま。キャンセルなら何もしない。
// 新しいイベントを選ぶと watch(selectedEvent) がフォーム・チップ・バッジを自動でロードし直す。
function openEventPicker() {
  eventPickerOpen.value = true
}

// 選択中イベントの表示名（code — title）。イベント選択モーダルのボタン・コンソール見出しで共用。
function eventTitle(code: string): string {
  return catalogEntries.value.find((e) => e.eventCode === code)?.title ?? ''
}

function errMsg(e: unknown): string {
  const err = e as { data?: { statusMessage?: string; message?: string }; message?: string }
  return err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? String(e)
}

async function loadCatalog() {
  if (loadingList.value) return
  loadingList.value = true
  try {
    const j = await $fetch<{ entries?: CatalogEntry[] }>('/api/catalog')
    catalogEntries.value = j.entries ?? []
    // 2027-01-02: 成功時の「catalog: N 件」トーストは廃止（Info 相当・読込中は下にスピナーを出す）。
    // 空と失敗だけは要対応なので残す。
    if (!catalogEntries.value.length) toast.add({ title: 'イベントが登録されていません', color: 'error', duration: 7000 })
  } catch (e) {
    toast.add({ title: `catalog 読み込み失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    loadingList.value = false
  }
}

async function loadEvent() {
  if (!selectedEvent.value || loadingForm.value) return
  loadingForm.value = true
  // マッピング（番号列＋データシート名の特定）
  let sheetNameHint = ''
  try {
    const m = await $fetch<{ mapping?: Mapping }>('/api/mapping', { query: { event: selectedEvent.value } })
    numberColumn.value = m.mapping?.numberColumn ?? ''
    sheetNameHint = m.mapping?.sheetName ?? ''
  } catch {
    /* マッピング未設定でもヘッダーは読む（番号列不明なら hub がエラーを返す） */
  }
  // ヘッダーから動的フォーム生成。対象シートは「マッピングの sheetName」を優先
  // （Google 既定の空「シート1」が先頭だと入力欄 0 列になる問題への対策・2026-12-26 実測）。
  try {
    const j = await $fetch<{ headers?: SheetHeaders[] }>('/api/headers', { query: { event: selectedEvent.value } })
    const all = j.headers ?? []
    const first =
      (sheetNameHint ? all.find((h) => h.sheet === sheetNameHint) : undefined) ??
      all.find((h) => (h.headers ?? []).length > 0)
    if (!first) {
      toast.add({ title: 'シートがありません', color: 'error', duration: 7000 })
      loadingForm.value = false
      return
    }
    currentHeaders.value = first.headers ?? []
    formValues.value = {}
    for (const h of currentHeaders.value) {
      if (h !== numberColumn.value) formValues.value[h] = ''
    }
    // 2027-01-02: 「フォーム準備完了（N 列）」トーストは廃止。読み込みの完了は
    // フォーム自体が現れることが合図で、件数表示は Info 程度の価値しかなかった。
  } catch (e) {
    toast.add({ title: `ヘッダー取得失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    loadingForm.value = false
  }
}

async function submit() {
  submitting.value = true
  try {
    const j = await $fetch<{ number?: string; fields?: Record<string, string>; job?: { id?: string } }>(
      '/api/enroll',
      {
        method: 'POST',
        body: { eventId: selectedEvent.value, values: formValues.value, window: windowNo.value.trim() },
      },
    )
    const label = j.fields?.['よみがな'] || j.fields?.['参加者名'] || ''
    toast.add({ title: `登録完了: 受付番号 ${j.number ?? ''}${label ? `（${label}）` : ''} → 印刷キュー投入${j.job?.id ? ` [job ${j.job.id.slice(0, 8)}]` : ''}`, color: 'success', duration: 4000 })
    // フォームをクリア（番号列以外）
    for (const h of currentHeaders.value) {
      if (h !== numberColumn.value) formValues.value[h] = ''
    }
  } catch (e) {
    toast.add({ title: `登録失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    submitting.value = false
  }
}

// コンソールの補助パネル（2026-12-30・受付に集中できる画面へ）:
// 「イベントを変更」「対象名簿シートを開く」は ⋯ メニューに隠し、
// 画面冒頭の説明は「ヘルプ」選択時のみ表示（普段は目につかない）。
const consoleMenuOpen = ref(false)
const helpOpen = ref(false)
// 2027-01-01: イベント選択・窓口設定をモーダル化。「受付中」のコンソール領域とは別に、
// 選択はオーバーレイ（UModal）で行う（キャンセルすれば直前のイベントはそのまま）。
const eventPickerOpen = ref(false)
const windowSettingsOpen = ref(false)

// ⋯ メニューの項目（2027-01-01: 窓口設定を独立項目へ）。
// 窓口はイベントに紐づかない端末設定（localStorage）のため「イベントを変更」とは別に
// 受付中いつでも変更できる。項目タップで自動クローズするため旧「閉じる」項目は不要
// （catalog と同じ流儀）。
const consoleMenuItems = computed(() => [
  { label: '窓口を設定', onSelect: () => { windowSettingsOpen.value = true } },
  { label: 'イベントを変更', onSelect: () => { eventPickerOpen.value = true } },
  ...(targetSheetId.value
    ? [{ label: '対象名簿シートを開く', href: sheetUrl(targetSheetId.value), target: '_blank', rel: 'noopener' }]
    : []),
])

// ===== 「探して印刷」タブ（2026-12-28 受付機能） =====
const activeTab = ref<'search' | 'new'>('search')
const searchQuery = ref('')
const searchResults = ref<SearchMatch[]>([])
const searching = ref(false)
const searchError = ref('')
// チップ絞り込み（2026-12-29）: 選択/解除のトグル値（複数可・完全一致・hub 側で絞込）。フリーキーワードと独立。
const activeFilters = ref<string[]>([])
const categories = ref<Categories | null>(null)
const printedNumbers = ref<string[]>([])
const printing = ref(false)

// ===== グループ印刷（2026-12-29 代表者受付: メンバー1人 → グループ全員） =====
// 「探して印刷」の結果からメンバー1人の「グループを印刷」でグループ全員を表示→選んで印刷。
// 遅参者はチェックを外して後で個別印刷する。
const groupLoading = ref(false)
// 2027-01-01: groupError は廃止（エラーはトーストへ。パネルは「取得成功」の時のみ表示）
const groupName = ref('')
const groupMembers = ref<GroupMember[]>([])
const groupSelected = ref<string[]>([]) // 選択中の受付番号（既定: 未印刷の全員）
const groupPrinting = ref(false)

// typeahead: 入力停止 300ms で検索（打つ負担を最小化）
let searchTimer: ReturnType<typeof setTimeout> | null = null
function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer)
  // debounce 待ち中も「検索中」を即時表示（検索実行前に「見つかりません」＋ボタンが一瞬出るのを防止）
  searching.value = true
  searchTimer = setTimeout(runSearch, 300)
}

// キーワードをクリア（×ボタン・2026-12-29 clearable）: 未処理の debounce を中止し空文字で即検索
function clearSearch() {
  if (searchTimer) {
    clearTimeout(searchTimer)
    searchTimer = null
  }
  searchQuery.value = ''
  runSearch()
}

async function runSearch() {
  if (!selectedEvent.value) {
    searching.value = false // onSearchInput が true にしていた場合はこちらも戻す（スピナー残留防止）
    searchResults.value = []
    searchError.value = ''
    return
  }
  searching.value = true
  searchError.value = ''
  try {
    const j = await $fetch<{ matches?: SearchMatch[] }>('/api/search', {
      query: { event: selectedEvent.value, q: searchQuery.value, f: activeFilters.value.join(',') },
    })
    searchResults.value = j.matches ?? []
  } catch (e) {
    // 2027-01-01: インラインエラー表示 → トースト（操作結果は一時情報としてトーストが自然）。
    // searchError は「ヒットなし案内・ヒントを出さない」ためのゲートフラグとしてのみ保持。
    searchError.value = errMsg(e)
    searchResults.value = []
    toast.add({ title: `検索失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    searching.value = false
  }
}

// カテゴリチップ（mapping filterColumns の distinct 値）。未設定なら null（チップなし）
async function loadCategories() {
  if (!selectedEvent.value) {
    categories.value = null
    return
  }
  try {
    const j = await $fetch<Categories>('/api/categories', { query: { event: selectedEvent.value } })
    categories.value = j.columns.length ? j : null
  } catch {
    categories.value = null
  }
}

// 印刷済み番号（受付画面のバッジ用・DO 冪等キャッシュ）
async function loadPrinted() {
  if (!selectedEvent.value) {
    printedNumbers.value = []
    return
  }
  try {
    const j = await $fetch<{ numbers?: string[] }>('/api/printed', { query: { event: selectedEvent.value } })
    printedNumbers.value = j.numbers ?? []
  } catch {
    printedNumbers.value = []
  }
}

// チップ tapped → 選択/解除をトグル（複数可・キーワードと独立・キーワードとは AND 結合・2026-12-29）。
// 旧実装はキーワード化して既存入力を上書きしていたため、フィルタとフリーキーワードの併用に変えた。
function toggleFilter(v: string) {
  if (activeFilters.value.includes(v)) activeFilters.value = activeFilters.value.filter((x) => x !== v)
  else activeFilters.value = [...activeFilters.value, v]
  runSearch()
}

// チップをすべて解除
function clearFilters() {
  activeFilters.value = []
  runSearch()
}

// 「新規登録」タブへ切り替えるとき、選択中のカテゴリチップをフォームへ引き継ぐ（2026-12-29）。
// 「探して見つからなかった → じゃあ新規登録」の流れで、検索中に選んだチップ値（カテゴリ・所属など）を
// 新規登録フォームの該当列（filterColumns）に再利用し、再入力を省く。
// （フリーキーワードは引き継がない — 検索断片であり特定列に対応しないため。）
function carryChipsToForm() {
  if (!categories.value || !currentHeaders.value.length) return
  let carried = 0
  for (const col of categories.value.columns) {
    if (!currentHeaders.value.includes(col)) continue
    const colValues = categories.value.values[col] ?? []
    const selected = colValues.filter((v) => activeFilters.value.includes(v))
    const first = selected[0]
    if (first !== undefined) {
      formValues.value[col] = first
      carried++
    } else {
      // チップ未選択の列: 欄が今その列のチップ値（チップ由来）を保持しているときだけクリアする。
      // 手入力した値は消さない（2026-12-29「前のチップの値が残る」問題の修正）。
      const cur = formValues.value[col]
      if (cur !== undefined && colValues.includes(cur)) formValues.value[col] = ''
    }
  }
  if (carried > 0) toast.add({ title: `チップ${carried}件を新規登録フォームに引き継ぎました`, color: 'success', duration: 4000 })
}

// 「新規登録」タブへの切替でチップを引き継ぐ
watch(activeTab, (tab) => {
  if (tab === 'new') carryChipsToForm()
})

// 結果をタップして印刷（checkin: 番号照合 → 二重防止 → 受付ログ → 印刷キュー）。
// reprint（意図的な再印刷・2026-12-30）: 二重防止を回避して印刷キューへ再投入。ログは「reprint」と記録。
async function doPrint(m: SearchMatch, reprint = false) {
  if (!selectedEvent.value || !m.number) return
  printing.value = true
  try {
    const j = await $fetch<{ status?: string; message?: string; number?: string }>('/api/checkin', {
      method: 'POST',
      body: { eventId: selectedEvent.value, number: m.number, window: windowNo.value.trim(), reprint },
    })
    if (j.status === 'recorded') {
      if (!printedNumbers.value.includes(m.number)) printedNumbers.value = [...printedNumbers.value, m.number]
      const label = reprint ? '再印刷' : '印刷キュー投入'
      toast.add({ title: `${label}: 受付番号 ${j.number ?? m.number}${j.message ? `（${j.message}）` : ''}`, color: 'success', duration: 4000 })
    } else if (j.status === 'done') {
      toast.add({ title: `記録済みです: ${j.message ?? '印刷済みです'}`, color: 'error', duration: 7000 })
    } else {
      toast.add({ title: `見つかりません: ${j.message ?? '該当する受付番号がありません'}`, color: 'error', duration: 7000 })
    }
  } catch (e) {
    toast.add({ title: `印刷失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    printing.value = false
  }
}

// 検索結果のメンバー1人（受付番号）からグループ全員を取得し、チェック一覧表示（2026-12-29 代表者受付）
async function loadGroupFor(identifier: string) {
  // 2027-01-01: エラー表示をインライン → トーストへ（例: ハブの「…が見つかりません」）。
  // 失敗時はパネルを表示せず、トーストのみで伝える。
  if (!selectedEvent.value) {
    toast.add({ title: 'まずイベントを選んでください', color: 'error', duration: 7000 })
    return
  }
  const q = identifier.trim()
  if (!q) {
    toast.add({ title: 'メンバーの受付番号が不明です', color: 'error', duration: 7000 })
    return
  }
  groupLoading.value = true
  groupName.value = ''
  groupMembers.value = []
  groupSelected.value = []
  try {
    const j = await $fetch<{ group?: string; members?: GroupMember[] }>('/api/group', {
      query: { event: selectedEvent.value, q },
    })
    groupName.value = j.group ?? ''
    groupMembers.value = j.members ?? []
    // 既定選択: 「未印刷」の全員（印刷済みはバッジ付き・既定では外す。再印刷したいときだけ手動選択）
    groupSelected.value = groupMembers.value.filter((m) => !m.printed && m.number).map((m) => m.number)
  } catch (e) {
    toast.add({ title: errMsg(e), color: 'error', duration: 7000 })
  } finally {
    groupLoading.value = false
  }
}

// 選択中のグループメンバーを印刷（checkin を1人ずつ）。印刷済み→再印刷・未印刷→印刷を1ボタンで自動判別（2026-12-30）。
async function printGroup() {
  if (!selectedEvent.value || groupSelected.value.length === 0) return
  groupPrinting.value = true
  let recorded = 0
  let done = 0
  let failed = 0
  const failedNumbers: string[] = []
  try {
    for (const number of groupSelected.value) {
      // 印刷済み→再印刷（冪等判定を回避）・未印刷→通常印刷（2026-12-30: 1ボタンで自動判別）
      const reprint = groupMembers.value.find((m) => m.number === number)?.printed ?? false
      try {
        const j = await $fetch<{ status?: string; number?: string }>('/api/checkin', {
          method: 'POST',
          body: { eventId: selectedEvent.value, number, window: windowNo.value.trim(), reprint },
        })
        if (j.status === 'recorded') {
          recorded++
          if (!printedNumbers.value.includes(number)) printedNumbers.value = [...printedNumbers.value, number]
        } else if (j.status === 'done') {
          done++
        } else {
          failed++
          failedNumbers.push(number)
        }
      } catch {
        failed++
        failedNumbers.push(number)
      }
    }
    const parts: string[] = []
    if (recorded) parts.push(`${recorded}件 印刷キュー投入`)
    if (done) parts.push(`${done}件 記録済み`)
    if (failed) parts.push(`${failed}件 失敗${failedNumbers.length ? `（${failedNumbers.join('・')}）` : ''}`)
    const printOk = recorded > 0 && failed === 0
    toast.add({
      title: `グループ印刷: ${parts.join('・') || '対象なし'}`,
      color: printOk ? 'success' : 'error',
      duration: printOk ? 4000 : 7000,
    })
    await loadPrinted() // 印刷済みバッジを更新
    // 印刷が完了したらグループパネルを閉じる（残って「作業未完」に見えるのを防ぐ・2026-12-29）。
    // 失敗があった時だけパネルを残し、その分やり直せるようにする。
    if (failed === 0) {
      groupMembers.value = []
      groupName.value = ''
      groupSelected.value = []
    }
  } catch (e) {
    toast.add({ title: `グループ印刷失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    groupPrinting.value = false
  }
}

// グループパネルの選択トグル（2026-12-30）: 複数人選択（再印刷・あとから印刷）の工数を削減。
function selectAllGroup() {
  groupSelected.value = groupMembers.value.map((m) => m.number).filter(Boolean)
}
function clearGroupSelection() {
  groupSelected.value = []
}
function invertGroupSelection() {
  const all = groupMembers.value.map((m) => m.number).filter(Boolean)
  groupSelected.value = all.filter((n) => !groupSelected.value.includes(n))
}
// 2027-01-01: UCheckbox 化に伴う 1 件単位のトグル（旧 v-model 配列 checkbox と同じ集合演算）
function toggleGroupMember(number: string, checked: unknown) {
  if (!number) return
  const i = groupSelected.value.indexOf(number)
  if (checked && i === -1) groupSelected.value.push(number)
  else if (!checked && i !== -1) groupSelected.value.splice(i, 1)
}

// イベント選択時に カテゴリチップ＋印刷済みバッジ＋新規登録フォーム を自動読み込み
// （旧 ENROLL は手動の「読み込み」ボタンだったが、受付ではイベント確定が前提のため自動化・2026-12-29）
watch(selectedEvent, (ev) => {
  if (ev) {
    loadCategories()
    loadPrinted()
    loadEvent() // 新規登録フォームも自動読み込み（タブを切り替えた時点で既に対応れている）
    searchQuery.value = ''
    activeFilters.value = [] // イベント切り替え時はチップ選択もクリア
    searchResults.value = []
    searchError.value = ''
    // グループ印刷の状態もイベント切り替え時はクリア（2026-12-29）
    groupName.value = ''
    groupMembers.value = []
    groupSelected.value = []
  }
})

const route = useRoute()
// 受付開始の優先順位（2026-12-30 フロー刷新）:
//  1) ?event=<code>（事前選択・有効ならそのまま開始）
//  2) 端末に保存済みの前回イベント（catalog に存在すれば自動復元＝イベント選択済みのまま開く）
//  3) どちらもない → イベント選択モーダルを自動で開く（2027-01-01: インライン画面 → モーダル）
// watch(selectedEvent) が発火し、フォーム・カテゴリチップ・印刷済みバッジを自動読み込む。
onMounted(async () => {
  loadWindow() // 端末に保存済みの窓口（counter）を復元（2026-12-29）
  await loadCatalog()
  const qe = route.query.event
  const qt = route.query.tab
  const valid = (code: string) => catalogEntries.value.some((e) => e.eventCode === code)
  if (qe && valid(String(qe))) {
    selectedEvent.value = String(qe)
    saveEvent(String(qe)) // ?event でも端末の記憶を最新に寄せる
    if (qt === 'new') activeTab.value = 'new'
    return
  }
  const saved = loadSavedEvent()
  if (saved && valid(saved)) {
    selectedEvent.value = saved
  }
  // イベント未確定なら選択モーダルを即表示（窓口設定は ⋯ → 窓口を設定・初回は選択時に促す）
  if (!selectedEvent.value) eventPickerOpen.value = true
})
</script>

<template>
  <div class="mx-auto max-w-2xl">
    <!-- タイトル領域（2026-12-30・受付に集中できる画面へ）:
         受付中はイベント名をタイトル的に表示＋窓口を補足表示。右端は ⋯（設定メニュー）と
         ?（ヘルプ）のみ。普段は「イベントを変更」「名簿シート」「説明」目に表示しない。
         イベント未確定時はフォールバックカード（選択モーダルの reopen 手段）のみ。
         2026-12-31: Nuxt UI ネイティブ化（UBadge/UButton/UDropdownMenu・セマンティックカラー） -->
    <template v-if="selectedEvent">
      <!-- 2027-01-01: h1（イベント名）をアプリバー（#page-title）へ Teleport。長いイベント名は
           truncate（title 属性で全文）。窓口・イベントコードの補足行はページ内に残す。
           ⋯／? は #page-actions へ。 -->
      <ClientOnly><Teleport to="#page-title">
        <h1
          class="truncate text-sm font-semibold text-highlighted"
          :title="eventTitle(selectedEvent) || selectedEvent"
        >
          {{ eventTitle(selectedEvent) || selectedEvent }}
        </h1>
      </Teleport></ClientOnly>
      <ClientOnly><Teleport to="#page-actions">
        <div class="flex shrink-0 gap-1">
          <!-- ⋯ メニュー（設定類・2027-01-01 刷新）: 窓口を設定／イベントを変更／名簿シート。
               窓口は端末設定・イベントは受付対象のため、別項目・別モーダルで操作する。
               固定幅は撤廃済み（Nuxt UI 標準＝min-w-32＋自動伸張）。 -->
          <UDropdownMenu v-model:open="consoleMenuOpen" :items="consoleMenuItems">
            <UButton
              variant="ghost"
              color="neutral"
              size="xs"
              :aria-expanded="consoleMenuOpen"
              title="受付の設定（窓口・イベント・名簿シート）"
            >⋯</UButton>
          </UDropdownMenu>
          <UButton
            variant="ghost"
            color="neutral"
            size="xs"
            :aria-expanded="helpOpen"
            title="使い方の説明"
            @click="helpOpen = true"
          >?</UButton>
        </div>
      </Teleport></ClientOnly>
      <p class="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <UBadge color="primary" variant="solid" size="xs">
          窓口 {{ windowNo || '—' }}
        </UBadge>
        <span>{{ selectedEvent }}</span>
      </p>

      <!-- ヘルプ（2027-01-01: インラインパネル → UModal）。? は恒常トリガー・⋯（操作系）と
           役割が異なるため統合しない（designer/index は ⋯ を持たず ? のみ＝恒常）。
           説明は読み取り専用のため、画面を隠さないモーダルでも短文故に実害なし。 -->
      <UModal v-model:open="helpOpen">
        <template #content>
          <UCard>
            <template #header>
              <h3 class="text-base font-semibold text-highlighted">使い方の説明</h3>
            </template>
            <!-- 2027-01-01: catalog/index と同じ「太字リード行＋説明」の構成へ再編
                 （見劣り指摘・文言の意味は従来どおり保持） -->
            <p class="text-sm font-semibold text-highlighted">参加者を特定して券面を印刷します</p>
            <p class="mt-2 text-sm text-muted">
              <strong>探して印刷</strong>は、受付番号・氏名・所属で事前申込済み（または既に受付済み）の方を探してひとりずつ印刷します。代表者受付は、結果の「グループを印刷」でグループ全員をまとめて印刷できます。<br />
              <strong>新規登録</strong>は、申込がない方をその場で名簿に登録して印刷します。
            </p>
            <p class="mt-2 text-sm text-muted">印刷は RUNNER（受付PC）の印刷キューから行われます。見つからなかった方は「新規登録へ」からその場で登録できます。</p>
            <template #footer>
              <div class="flex justify-end">
                <UButton @click="helpOpen = false">閉じる</UButton>
              </div>
            </template>
          </UCard>
        </template>
      </UModal>
    </template>
    <!-- 未確定時もタイトルはアプリバーへ（受付）。詳細は下のフォールバックカードに。 -->
    <ClientOnly v-else><Teleport to="#page-title">
      <h1 class="truncate text-sm font-semibold text-highlighted">受付</h1>
    </Teleport></ClientOnly>

    <!-- イベント未確定のフォールバック（2027-01-01: 旧インライン選択画面は廃止）。
         選択モーダルを閉じてもイベントがない間は、ここから選び直せる。
         窓口番号は端末設定のため常時変更できる（値をボタンラベルに表示）。 -->
    <UCard v-if="!selectedEvent" class="mb-4">
      <p class="mb-2 text-xs text-muted">受付は開始されていません。</p>
      <div class="flex flex-wrap gap-2">
        <UButton size="sm" @click="openEventPicker">イベントを選んで開始</UButton>
        <UButton size="sm" variant="outline" color="neutral" @click="windowSettingsOpen = true">
          窓口: {{ windowNo.trim() || '未設定' }}
        </UButton>
      </div>
    </UCard>

    <!-- タブ切り替え（探して印刷／新規登録）— 受付中のメイン操作
         2026-12-31: UButton（outline neutral）へ。選択中は bg-muted + font-semibold
         （独自の bg-blue-50 をセマンティックトークンに置換・ダークモード対応） -->
    <div class="mb-3 flex gap-2">
      <UButton
        class="flex-1"
        :class="activeTab === 'search' ? 'bg-muted font-semibold' : ''"
        variant="outline"
        color="neutral"
        @click="activeTab = 'search'"
      >探して印刷</UButton>
      <UButton
        class="flex-1"
        :class="activeTab === 'new' ? 'bg-muted font-semibold' : ''"
        variant="outline"
        color="neutral"
        @click="activeTab = 'new'"
      >新規登録</UButton>
    </div>

    <!-- タブ1: 探して印刷（2026-12-31: Nuxt UI ネイティブ化・セマンティックカラー） -->
    <UCard v-if="activeTab === 'search'">
      <p class="mb-2 text-xs text-muted">
        受付番号・氏名・所属などを入力すると候補が出ます。<strong>タップで印刷</strong>できます。
        チップは選択/解除でき（複数選択可）、キーワードでさらに絞れます。
      </p>

      <!-- カテゴリ絞り込みチップ（mapping filterColumns）。選択/解除トグル（複数可・2026-12-29）。未設定なら非表示。
           2026-12-31: UButton（outline neutral・xs）へ。選択中は bg-muted + font-semibold。
           （UChip は装飾用バッジのためインタラクティブなトグルチップには不向き・ボタンを維持） -->
      <div v-if="categories && categories.columns.length" class="mb-3">
        <div v-for="col in categories.columns" :key="col" class="mb-1">
          <span class="text-[10px] text-muted">{{ col }} で絞る:</span>
          <div class="flex flex-wrap gap-1">
            <UButton
              v-for="v in categories.values[col] ?? []"
              :key="`${col}-${v}`"
              size="xs"
              variant="outline"
              color="neutral"
              :class="activeFilters.includes(v) ? 'bg-muted font-semibold' : ''"
              :aria-pressed="activeFilters.includes(v)"
              @click="toggleFilter(v)"
            >{{ v }}</UButton>
          </div>
        </div>
        <!-- チップ解除ボタン行は高さを予約（h-8）: チップの切替でチップブロックの高さが
             変わらず、ページ下端の	jitter を防ぐ（2026-12-29） -->
        <div class="mt-1 h-8">
          <UButton
            v-if="activeFilters.length"
            size="xs"
            variant="outline"
            color="neutral"
            @click="clearFilters"
          >チップを解除（{{ activeFilters.length }}）</UButton>
        </div>
      </div>

      <!-- 検索ボックス（typeahead・clearable: 入力があるとき右に × ボタン・2026-12-29）
           2026-12-31: UFormField＋UInput へ（@input はネイティブ input 経由のまま・debounce ロジックは不変。
           クリアは custom のまま＝未処理 debounce を中止して即検索する挙動を維持） -->
      <UFormField label="さがす（受付番号・氏名・所属など）">
        <div class="relative">
          <UInput
            v-model="searchQuery"
            placeholder="例: 042 ／ 山田 ／ 音楽"
            :ui="{ base: 'pr-8' }"
            @input="onSearchInput"
          />
          <UButton
            v-if="searchQuery"
            class="absolute right-2 top-1/2 -translate-y-1/2"
            variant="ghost"
            color="neutral"
            size="xs"
            title="キーワードをクリア"
            aria-label="キーワードをクリア"
            @click="clearSearch"
          >✕</UButton>
        </div>
      </UFormField>

      <!-- 検索状態＋結果領域: min-height コンテナで高さを安定させ、ページ下端の変化による
           スクロール	jitter（上下ピクピク）を防ぐ（2026-12-29）
           2026-12-31: 行コンテナは border-default/bg-muted、ステータス pill は UBadge へ（セマンティックカラー） -->
      <div class="min-h-[9rem]">
      <p v-if="searching" class="mt-2 text-xs text-muted">検索中…</p>
      <!-- 2027-01-01: 検索失敗のインライン表示は廃止（トーストへ・searchError は表示ゲートのみ） -->

      <!-- 検索結果（タップで印刷・印刷済みバッジ） -->
      <div v-if="searchResults.length" class="mt-2 flex flex-col gap-2">
        <div v-for="m in searchResults" :key="m.number" class="rounded border border-default bg-muted p-2">
          <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span class="text-xs text-highlighted">
              <span v-if="m.number" class="font-semibold">#{{ m.number }}</span>
              <!-- 項目名と値の視覚差（2026-12-29）: 項目名は 小さく・薄色、値は 太字・濃色で注目させる -->
              <span
                v-for="(v, k) in m.fields"
                :key="k"
                class="ml-2 inline-flex items-baseline gap-1"
              >
                <span class="text-[10px] text-toned">{{ k }}</span>
                <span class="font-semibold text-highlighted">{{ v }}</span>
              </span>
            </span>
            <span class="flex items-center gap-1">
              <UBadge
                v-if="printedNumbers.includes(m.number)"
                color="neutral"
                variant="subtle"
                size="xs"
              >印刷済み ✓</UBadge>
              <!-- 印刷済み →「再印刷」（意図的な再発行・2026-12-30）: 二重防止を回避して印刷キューへ再投入 -->
              <UButton
                v-if="printedNumbers.includes(m.number)"
                size="xs"
                variant="outline"
                color="neutral"
                :disabled="printing || !m.number"
                @click="doPrint(m, true)"
              >再印刷</UButton>
              <UButton
                v-else
                size="xs"
                variant="outline"
                color="neutral"
                :disabled="printing || !m.number"
                @click="doPrint(m)"
              >印刷</UButton>
              <!-- 代表者受付（2026-12-29）: この人のグループ全員をチェック表示→選んで印刷 -->
              <UButton
                v-if="m.number"
                size="xs"
                variant="outline"
                color="neutral"
                :disabled="groupLoading || !m.number"
                @click="loadGroupFor(m.number)"
              >グループを印刷</UButton>
            </span>
          </div>
        </div>
      </div>
      <!-- ヒットなし: 「見つかりません」＋「新規登録」ボタン（ヒット時の印刷ボタンと並ぶ流れ・2026-12-29）。
           クリックで新規登録タブへ＝選択中チップは carryChipsToForm がフォームへ引き継ぐ -->
      <div v-else-if="!searching && !searchError && (searchQuery.trim() || activeFilters.length)" class="mt-2">
        <p class="text-xs text-muted">
          該当する参加者が見つかりません。別の言い方（番号・名前の一部・所属）で試してください。
        </p>
        <UButton class="mt-1" size="sm" variant="outline" color="neutral" @click="activeTab = 'new'">新規登録へ</UButton>
        <p v-if="activeFilters.length" class="mt-1 text-[10px] text-toned">
          選択中のチップは新規登録フォームに引き継がれます。
        </p>
      </div>
      <p v-else-if="!searching && !searchError" class="mt-2 text-xs text-muted">キーワードを入力すると検索します。上のチップで絞ることもできます。</p>
      </div>

      <!-- グループ印刷パネル（2026-12-29 代表者受付）: 検索結果の「グループを印刷」で表示。
           メンバー1人を起点にグループ全員をチェック表示→選んで印刷。遅参者は外して後で個別印刷。
           2026-12-31: 行コンテナは border-default/bg-muted（選択中は border-primary）、
           pill は UBadge、印刷ボタンは UButton(:loading) へ（セマンティックカラー） -->
      <!-- 2027-01-01: エラー時はパネルを出さない（トーストへ）。取得中と成功時のみ表示 -->
      <template v-if="groupMembers.length || groupLoading">
        <p v-if="groupLoading" class="mt-2 text-xs text-muted">グループを取得中…</p>
        <template v-else-if="groupMembers.length">
          <p class="mt-2 text-xs text-muted">
            グループ <strong>{{ groupName }}</strong> ・ {{ groupMembers.length }} 名
            <span v-if="groupSelected.length" class="ml-2 text-muted">（{{ groupSelected.length }} 名を選択中）</span>
          </p>
          <!-- 選択トグル（2026-12-30）: 複数人選択（再印刷・あとから印刷）の工数削減 -->
          <div class="mt-1 flex gap-2">
            <UButton size="xs" variant="outline" color="neutral" :disabled="groupPrinting" @click="selectAllGroup">全チェック</UButton>
            <UButton size="xs" variant="outline" color="neutral" :disabled="groupPrinting" @click="clearGroupSelection">チェック解除</UButton>
            <UButton size="xs" variant="outline" color="neutral" :disabled="groupPrinting" @click="invertGroupSelection">反転</UButton>
          </div>
          <div class="mt-2 flex flex-col gap-2">
            <div
              v-for="m in groupMembers"
              :key="m.number"
              class="rounded border p-2"
              :class="groupSelected.includes(m.number) ? 'border-primary bg-muted' : 'border-default'"
            >
              <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <!-- 2027-01-01: ネイティブ checkbox（v-model 配列）→ UCheckbox＋toggleGroupMember。
                     選択状態の判定（border-primary）と printGroup の groupSelected 読みは不変 -->
                <div class="flex flex-wrap items-center gap-1 text-xs text-highlighted">
                  <UCheckbox
                    :model-value="!!m.number && groupSelected.includes(m.number)"
                    :disabled="!m.number"
                    @update:model-value="(v) => toggleGroupMember(m.number, v)"
                  />
                  <span v-if="m.number" class="font-semibold">#{{ m.number }}</span>
                  <span
                    v-for="(v, k) in m.fields"
                    :key="k"
                    class="ml-2 inline-flex items-baseline gap-1"
                  >
                    <span class="text-[10px] text-toned">{{ k }}</span>
                    <span class="font-semibold text-highlighted">{{ v }}</span>
                  </span>
                </div>
                <UBadge
                  v-if="m.printed"
                  color="neutral"
                  variant="subtle"
                  size="xs"
                >印刷済み ✓</UBadge>
              </div>
            </div>
          </div>
          <!-- 常時表示（選択を印刷・印刷済みは自動で再印刷・2026-12-30） -->
          <UButton
            class="mt-2"
            :loading="groupPrinting"
            :disabled="groupPrinting || groupSelected.length === 0"
            @click="printGroup()"
          >選択を印刷（{{ groupSelected.length }} 名）</UButton>
        </template>
      </template>
    </UCard>

    <!-- タブ2: 新規登録（既存 ENROLL フロー・イベント選択でフォーム自動読み込み・2026-12-29）
         2026-12-31: Nuxt UI ネイティブ化（UCard/UFormField/UInput/UButton(:loading)・セマンティックカラー） -->
    <UCard v-if="activeTab === 'new'">
      <!-- 2027-01-02: 読込中はスピナー＋スケルトン（小さな文字だけだと気づかれず、
           入力欄が出ていない状態を「このイベントは列が無い」と誤解されていた） -->
      <div v-if="loadingForm" class="mb-2 flex items-center gap-2 text-xs text-muted">
        <UIcon name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
        <span>フォーム（名簿シートの列）を読み込んでいます…</span>
      </div>
      <template v-if="loadingForm">
        <USkeleton class="mb-3 h-9 w-full" />
        <USkeleton class="mb-3 h-9 w-full" />
        <USkeleton class="mb-3 h-9 w-2/3" />
      </template>
      <div v-else-if="currentHeaders.length">
        <UFormField
          v-for="h in currentHeaders"
          :key="h"
          :label="h === numberColumn ? `${h}（自動採番）` : h"
          class="mb-3"
        >
          <UInput v-if="h === numberColumn" model-value="（自動採番）" disabled class="bg-muted" />
          <UInput v-else v-model="formValues[h]" />
        </UFormField>
        <UButton
          class="mt-2"
          :loading="submitting"
          :disabled="submitting || !selectedEvent"
          @click="submit"
        >{{ submitting ? '登録処理中…' : '登録して印刷へ' }}</UButton>
      </div>
      <div v-else>
        <p class="mb-2 text-xs text-muted">
          {{ selectedEvent
            ? 'フォームを読み込めませんでした。再読み込みできます。'
            : 'イベントを選ぶとフォームが自動で読み込まれます（名簿の列に基づく入力欄が出ます・窓口番号は画面上部に表示）。' }}
        </p>
        <UButton v-if="selectedEvent" size="xs" variant="outline" color="neutral" @click="loadEvent">再読み込み</UButton>
      </div>
    </UCard>

    <!-- ===== 2027-01-01: イベント選択・窓口設定をモーダル化 =====
         「受付中」のコンソール領域とは別にオーバーレイで操作する（利用者が受付画面と
         認識するエリアを汚さない）。初回（保存イベントなし）は onMounted で自動表示。 -->

    <!-- イベント選択（どのイベントの受付を始めるか）: 確定まで受付中のイベントは不変。
         窓口未設定のときイベントを選ぶと、このモーダ上に窓口設定モーダルを重ねて開く。 -->
    <UModal v-model:open="eventPickerOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">どのイベントの受付を始めるか</h3>
          </template>
          <p class="mb-2 text-xs text-muted">
            選ぶと受付コンソールが開きます。
            <span v-if="!windowNo.trim()" class="text-error">
              窓口番号が未設定です。イベントを選ぶと設定を促します。
            </span>
          </p>
          <!-- 2027-01-02: 読込中はスピナー＋スケルトン（成功トースト廃止に伴い状態をここで示す） -->
          <div v-if="loadingList" class="flex flex-col gap-2">
            <div class="flex items-center gap-2 text-xs text-muted">
              <UIcon name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
              <span>catalog を読み込んでいます…</span>
            </div>
            <USkeleton class="h-9 w-full" />
            <USkeleton class="h-9 w-full" />
          </div>
          <div v-else class="flex flex-col gap-2">
            <UButton
              v-for="e in catalogEntries"
              :key="e.eventCode"
              variant="outline"
              color="neutral"
              class="justify-start"
              @click="onEventPick(e.eventCode)"
            >
              <!-- 人が何向けイベントか分かるよう title を併記（code は照合用に残す） -->
              <span class="font-semibold">{{ e.eventCode }}</span
              >{{ e.title ? ` — ${e.title}` : '' }}
            </UButton>
            <p v-if="!catalogEntries.length" class="text-xs text-muted">
              イベントが登録されていません。
              <UButton size="xs" variant="outline" color="neutral" @click="loadCatalog">再読み込み</UButton>
            </p>
          </div>
          <template #footer>
            <div class="flex justify-end">
              <UButton variant="outline" color="neutral" @click="eventPickerOpen = false">キャンセル</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>

    <!-- 窓口設定（端末設定・イベントに紐づかない）: ⋯ → 窓口を設定・初回のイベント選択時・
         フォールバックカードのどこからでも開ける。入力は既存 watch(windowNo) で自動保存。 -->
    <UModal v-model:open="windowSettingsOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">窓口を設定</h3>
          </template>
          <UFormField
            label="窓口番号"
            description="実名は禁止・短く。端末単位で保存され、次回以降は再入力不要。受付中も入力欄は出ず、画面上部に窓口番号が常に表示されます。"
          >
            <UInput v-model="windowNo" placeholder="例: 1 / A / 西口" maxlength="10" class="w-28" autofocus />
          </UFormField>
          <template #footer>
            <div class="flex justify-end">
              <UButton @click="windowSettingsOpen = false">OK</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>

  </div>
</template>