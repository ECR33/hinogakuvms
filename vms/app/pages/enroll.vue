<script setup lang="ts">
// 受付（当日受付コンソール・ENROLL から進化・2026-12-28）: 2 タブ制。
// - 「探して印刷」: 事前申込済み（または既に受付済み）の参加者を 受付番号・氏名・所属 で
//   特定して印刷する。番号入力／typeahead 検索／カテゴリチップ（filterColumns）／印刷済み
//   バッジ付きで、結果はタップして印刷（checkin）。スマホ入力が遅い事情に合わせ、
//   「打つ」より「タップで選ぶ」を優先し、カテゴリチップで選択肢を絞る（多すぎ対策）。
// - 「新規登録」: 既存 ENROLL フロー（動的管理フォーム → hub 自動採番 → 名簿行追加 → 印刷キュー）。
// 認証（役員）と membership は middleware が担保。状態メッセージは共有トースト。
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
// 「イベントを変更」で選択画面（準備画面）へ戻せる。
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

// 選択画面でイベントをタップ → 受付開始（窓口は「始める前に一度だけ設定する」
// 位置づけのため、未設定なら開始をブロックして促す・2026-12-30）。
function onEventPick(code: string) {
  if (!windowNo.value.trim()) {
    toast.add({ title: '先に窓口を設定してください（一度で十分・端末に保存されます）', color: 'error', duration: 7000 })
    return
  }
  selectedEvent.value = code
  saveEvent(code)
}

// 「イベントを変更」: 保存済みイベントを消して選択画面へ戻る（受付中の状態は破棄されない
// → 新しいイベントを選ぶと watch がフォーム・チップ・バッジを自動でロードし直す）。
function changeEvent() {
  try {
    localStorage.removeItem(EVENT_STORAGE_KEY)
  } catch {
    /* 無視 */
  }
  selectedEvent.value = ''
}

// 選択中イベントの表示名（code — title）。選択画面のボタン・コンソール見出しで共用。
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
    if (catalogEntries.value.length) toast.add({ title: `catalog: ${catalogEntries.value.length} 件`, color: 'success', duration: 4000 })
    else toast.add({ title: 'catalog にイベント行がありません', color: 'error', duration: 7000 })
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
    toast.add({ title: `フォーム準備完了（${currentHeaders.value.length} 列）`, color: 'success', duration: 4000 })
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
const groupError = ref('')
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
    searchError.value = errMsg(e)
    searchResults.value = []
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
  if (!selectedEvent.value) {
    groupError.value = 'まずイベントを選んでください'
    return
  }
  const q = identifier.trim()
  if (!q) {
    groupError.value = 'メンバーの受付番号が不明です'
    return
  }
  groupLoading.value = true
  groupError.value = ''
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
    groupError.value = errMsg(e)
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
    groupError.value = ''
  }
})

const route = useRoute()
// 受付開始の優先順位（2026-12-30 フロー刷新）:
//  1) ?event=<code>（事前選択・有効ならそのまま開始）
//  2) 端末に保存済みの前回イベント（catalog に存在すれば自動復元＝イベント選択済みのまま開く）
//  3) どちらもない → 「どのイベントの受付を始めるか」選択画面を表示（窓口設定もここで行う）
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
})
</script>

<template>
  <div class="mx-auto max-w-2xl">
    <!-- タイトル領域（2026-12-30・受付に集中できる画面へ）:
         受付中はイベント名をタイトル的に表示＋窓口を補足表示。右端は ⋯（設定メニュー）と
         ?（ヘルプ）のみ。普段は「イベントを変更」「名簿シート」「説明」目に表示しない。
         イベント未確定時は「受付」のみ（下の選択カードが本体）。 -->
    <template v-if="selectedEvent">
      <div class="mb-3 flex items-start justify-between gap-x-3">
        <div class="min-w-0">
          <h1 class="text-xl font-semibold leading-tight text-gray-900">
            {{ eventTitle(selectedEvent) || selectedEvent }}
          </h1>
          <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
            <span class="rounded bg-indigo-600 px-1.5 py-0.5 text-xs font-semibold text-white">
              窓口 {{ windowNo || '—' }}
            </span>
            <span>{{ selectedEvent }}</span>
          </p>
        </div>
        <div class="flex shrink-0 gap-1">
          <button
            class="btn px-2 py-1"
            :aria-expanded="consoleMenuOpen"
            title="受付の設定（イベント変更・名簿シート）"
            @click="consoleMenuOpen = !consoleMenuOpen"
          >⋯</button>
          <button
            class="btn px-2 py-1"
            :aria-expanded="helpOpen"
            title="使い方の説明"
            @click="helpOpen = !helpOpen"
          >?</button>
        </div>
      </div>

      <!-- ⋯ メニュー（設定類）。項目をタップしたら閉じる（イベント変更は画面ごと切り替わる）。 -->
      <div v-if="consoleMenuOpen" class="card mb-4">
        <div class="flex flex-col gap-2">
          <button class="btn text-left" @click="changeEvent(); consoleMenuOpen = false">
            イベントを変更（受付をやり直す）
          </button>
          <a
            v-if="targetSheetId"
            :href="sheetUrl(targetSheetId)"
            target="_blank"
            rel="noopener"
            class="btn text-left"
            @click="consoleMenuOpen = false"
          >対象名簿シートを開く ↗</a>
          <button class="btn text-left" @click="consoleMenuOpen = false">閉じる</button>
        </div>
        <p class="mt-2 text-[10px] text-gray-400">
          窓口番号の再設定は「イベントを変更」→ 選択画面で変更できます。
        </p>
      </div>

      <!-- ヘルプ（説明・普段は非表示・? で開閉） -->
      <div v-if="helpOpen" class="card mb-4">
        <p class="text-xs text-gray-600">
          参加者を特定して券面を印刷します。<strong>探して印刷</strong>は事前申込済み（または既に受付済み）の方を
          ひとりずつ、代表者受付は結果の「グループを印刷」でグループ全員をまとめて印刷できます。
          <strong>新規登録</strong>は申込がない方をその場で登録して印刷します。
        </p>
        <button class="btn mt-2" @click="helpOpen = false">閉じる</button>
      </div>
    </template>
    <h1 v-else class="mb-1 text-xl font-semibold">受付 — 受付を開始</h1>

    <!-- 受付開始フロー（2026-12-30 刷新）:
         イベント未確定のときだけ「どのイベントの受付を始めるか」選択画面を出す。
         窓口（counter）は「始める前に一度だけ設定する」位置づけ（端末保存・以降は非表示）。
         イベント未設定で開いたとき＝この画面、確定後＝コンソール（上のタイトル領域）。 -->
    <div v-if="!selectedEvent" class="card mb-4">
      <p class="mb-2 text-xs text-gray-600">
        <strong>どのイベントの受付を始めるか</strong>選んでください。選ぶと受付コンソールが開きます。
      </p>
      <label class="field-label">窓口番号（始める前に一度だけ設定・端末に保存されます）</label>
      <input v-model="windowNo" class="field-input w-28" placeholder="例: 1 / A / 西口" maxlength="10" />
      <p class="mt-1 text-[10px] text-gray-400">
        実名は禁止・短く。設定後は受付中も入力欄は出ず、画面上部に窓口番号が常に表示されます。
      </p>
      <div v-if="loadingList" class="mt-3 text-xs text-gray-500">
        <span class="spinner mr-1" aria-hidden="true" />catalog を読み込み中…
      </div>
      <div v-else class="mt-3 flex flex-col gap-2">
        <button
          v-for="e in catalogEntries"
          :key="e.eventCode"
          class="btn text-left"
          @click="onEventPick(e.eventCode)"
        >
          <!-- 人が何向けイベントか分かるよう title を併記（code は照合用に残す） -->
          <span class="font-semibold">{{ e.eventCode }}</span
          >{{ e.title ? ` — ${e.title}` : '' }}
        </button>
        <p v-if="!catalogEntries.length" class="text-xs text-gray-500">
          catalog にイベント行がありません。
          <button class="btn" @click="loadCatalog">再読み込み</button>
        </p>
      </div>
    </div>

    <!-- タブ切り替え（探して印刷／新規登録）— 受付中のメイン操作 -->
    <div class="mb-3 flex gap-2">
      <button class="btn flex-1" :class="activeTab === 'search' ? 'bg-blue-50 font-semibold' : ''" @click="activeTab = 'search'">
        探して印刷
      </button>
      <button class="btn flex-1" :class="activeTab === 'new' ? 'bg-blue-50 font-semibold' : ''" @click="activeTab = 'new'">
        新規登録
      </button>
    </div>

    <!-- タブ1: 探して印刷 -->
    <div v-if="activeTab === 'search'" class="card">
      <p class="mb-2 text-xs text-gray-600">
        受付番号・氏名・所属などを入力すると候補が出ます。<strong>タップで印刷</strong>できます。
        チップは選択/解除でき（複数選択可）、キーワードでさらに絞れます。
      </p>

      <!-- カテゴリ絞り込みチップ（mapping filterColumns）。選択/解除トグル（複数可・2026-12-29）。未設定なら非表示 -->
      <div v-if="categories && categories.columns.length" class="mb-3">
        <div v-for="col in categories.columns" :key="col" class="mb-1">
          <span class="text-[10px] text-gray-500">{{ col }} で絞る:</span>
          <div class="flex flex-wrap gap-1">
            <button
              v-for="v in categories.values[col] ?? []"
              :key="`${col}-${v}`"
              class="btn py-1 px-2 text-[11px]"
              :class="activeFilters.includes(v) ? 'bg-blue-50 ring-2 ring-blue-300 font-semibold' : ''"
              :aria-pressed="activeFilters.includes(v)"
              @click="toggleFilter(v)"
            >
              {{ v }}
            </button>
          </div>
        </div>
        <!-- チップ解除ボタン行は高さを予約（h-8）: チップの切替でチップブロックの高さが
             変わらず、ページ下端の	jitter を防ぐ（2026-12-29） -->
        <div class="mt-1 h-8">
          <button
            v-if="activeFilters.length"
            class="btn py-1 px-2 text-[11px]"
            @click="clearFilters"
          >
            チップを解除（{{ activeFilters.length }}）
          </button>
        </div>
      </div>

      <!-- 検索ボックス（typeahead・clearable: 入力があるとき右に × ボタン・2026-12-29） -->
      <label class="field-label">さがす（受付番号・氏名・所属など）</label>
      <div class="relative">
        <input
          v-model="searchQuery"
          class="field-input pr-8"
          placeholder="例: 042 ／ 山田 ／ 音楽"
          @input="onSearchInput"
        />
        <button
          v-if="searchQuery"
          class="absolute right-2 top-1/2 -translate-y-1/2 rounded px-2 py-1 text-xs text-gray-500 hover:bg-gray-100 hover:text-gray-800"
          title="キーワードをクリア"
          aria-label="キーワードをクリア"
          @click="clearSearch"
        >
          ✕
        </button>
      </div>

      <!-- 検索状態＋結果領域: min-height コンテナで高さを安定させ、ページ下端の変化による
           スクロール	jitter（上下ピクピク）を防ぐ（2026-12-29） -->
      <div class="min-h-[9rem]">
      <p v-if="searching" class="mt-2 text-xs text-gray-500">
        <span class="spinner mr-1" aria-hidden="true" />検索中…
      </p>
      <p v-else-if="searchError" class="mt-2 text-xs text-red-700">検索失敗: {{ searchError }}</p>

      <!-- 検索結果（タップで印刷・印刷済みバッジ） -->
      <div v-if="searchResults.length" class="mt-2 flex flex-col gap-2">
        <div v-for="m in searchResults" :key="m.number" class="rounded border border-gray-200 p-2">
          <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span class="text-xs text-gray-800">
              <span v-if="m.number" class="font-semibold">#{{ m.number }}</span>
              <!-- 項目名と値の視覚差（2026-12-29）: 項目名は 小さく・薄色、値は 太字・濃色で注目させる -->
              <span
                v-for="(v, k) in m.fields"
                :key="k"
                class="ml-2 inline-flex items-baseline gap-1"
              >
                <span class="text-[10px] text-gray-400">{{ k }}</span>
                <span class="font-semibold text-gray-900">{{ v }}</span>
              </span>
            </span>
            <span class="flex items-center gap-1">
              <span
                v-if="printedNumbers.includes(m.number)"
                class="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600"
              >印刷済み ✓</span>
              <!-- 印刷済み →「再印刷」（意図的な再発行・2026-12-30）: 二重防止を回避して印刷キューへ再投入 -->
              <button
                v-if="printedNumbers.includes(m.number)"
                class="btn py-1 px-2 text-[11px]"
                :disabled="printing || !m.number"
                @click="doPrint(m, true)"
              >再印刷</button>
              <button
                v-else
                class="btn py-1 px-2 text-[11px]"
                :disabled="printing || !m.number"
                @click="doPrint(m)"
              >印刷</button>
              <!-- 代表者受付（2026-12-29）: この人のグループ全員をチェック表示→選んで印刷 -->
              <button
                v-if="m.number"
                class="btn py-1 px-2 text-[11px]"
                :disabled="groupLoading || !m.number"
                @click="loadGroupFor(m.number)"
              >グループを印刷</button>
            </span>
          </div>
        </div>
      </div>
      <!-- ヒットなし: 「見つかりません」＋「新規登録」ボタン（ヒット時の印刷ボタンと並ぶ流れ・2026-12-29）。
           クリックで新規登録タブへ＝選択中チップは carryChipsToForm がフォームへ引き継ぐ -->
      <div v-else-if="!searching && !searchError && (searchQuery.trim() || activeFilters.length)" class="mt-2">
        <p class="text-xs text-gray-500">
          該当する参加者が見つかりません。別の言い方（番号・名前の一部・所属）で試してください。
        </p>
        <button class="btn mt-1 text-left" @click="activeTab = 'new'">新規登録へ</button>
        <p v-if="activeFilters.length" class="mt-1 text-[10px] text-gray-400">
          選択中のチップは新規登録フォームに引き継がれます。
        </p>
      </div>
      <p v-else-if="!searching && !searchError" class="mt-2 text-xs text-gray-500">キーワードを入力すると検索します。上のチップで絞ることもできます。</p>
      </div>

      <!-- グループ印刷パネル（2026-12-29 代表者受付）: 検索結果の「グループを印刷」で表示。
           メンバー1人を起点にグループ全員をチェック表示→選んで印刷。遅参者は外して後で個別印刷。 -->
      <template v-if="groupMembers.length || groupLoading || groupError">
        <p v-if="groupLoading" class="mt-2 text-xs text-gray-500">
          <span class="spinner mr-1" aria-hidden="true" />グループを取得中…
        </p>
        <p v-else-if="groupError" class="mt-2 text-xs text-red-700">{{ groupError }}</p>
        <template v-else-if="groupMembers.length">
          <p class="mt-2 text-xs text-gray-600">
            グループ <strong>{{ groupName }}</strong> ・ {{ groupMembers.length }} 名
            <span v-if="groupSelected.length" class="ml-2 text-gray-500">（{{ groupSelected.length }} 名を選択中）</span>
          </p>
          <!-- 選択トグル（2026-12-30）: 複数人選択（再印刷・あとから印刷）の工数削減 -->
          <div class="mt-1 flex gap-2">
            <button class="btn py-1 px-2 text-[11px]" :disabled="groupPrinting" @click="selectAllGroup">全チェック</button>
            <button class="btn py-1 px-2 text-[11px]" :disabled="groupPrinting" @click="clearGroupSelection">チェック解除</button>
            <button class="btn py-1 px-2 text-[11px]" :disabled="groupPrinting" @click="invertGroupSelection">反転</button>
          </div>
          <div class="mt-2 flex flex-col gap-2">
            <div
              v-for="m in groupMembers"
              :key="m.number"
              class="rounded border p-2"
              :class="groupSelected.includes(m.number) ? 'border-blue-300 bg-blue-50' : 'border-gray-200'"
            >
              <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <label class="flex items-center gap-1 text-xs text-gray-800">
                  <input type="checkbox" :value="m.number" v-model="groupSelected" :disabled="!m.number" />
                  <span v-if="m.number" class="font-semibold">#{{ m.number }}</span>
                  <span
                    v-for="(v, k) in m.fields"
                    :key="k"
                    class="ml-2 inline-flex items-baseline gap-1"
                  >
                    <span class="text-[10px] text-gray-400">{{ k }}</span>
                    <span class="font-semibold text-gray-900">{{ v }}</span>
                  </span>
                </label>
                <span
                  v-if="m.printed"
                  class="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-600"
                >印刷済み ✓</span>
              </div>
            </div>
          </div>
          <!-- 常時表示（選択を印刷・印刷済みは自動で再印刷・2026-12-30） -->
          <button class="btn-primary mt-2" :disabled="groupPrinting || groupSelected.length === 0" @click="printGroup()">
            <span v-if="groupPrinting" class="spinner mr-1" aria-hidden="true" />選択を印刷（{{ groupSelected.length }} 名）
          </button>
        </template>
      </template>
    </div>

    <!-- タブ2: 新規登録（既存 ENROLL フロー・イベント選択でフォーム自動読み込み・2026-12-29） -->
    <div v-if="activeTab === 'new'" class="card">
      <p v-if="loadingForm" class="mb-2 text-xs text-gray-500">
        <span class="spinner mr-1" aria-hidden="true" />フォームを読み込み中…
      </p>
      <div v-else-if="currentHeaders.length">
        <div v-for="h in currentHeaders" :key="h" class="mb-3">
          <label class="field-label">{{ h }}<span v-if="h === numberColumn">（自動採番）</span></label>
          <input v-if="h === numberColumn" class="field-input bg-blue-50 text-gray-500" value="（自動採番）" disabled />
          <input v-else v-model="formValues[h]" class="field-input" />
        </div>
        <button class="btn-primary mt-2" :disabled="submitting || !selectedEvent" @click="submit">
          <span v-if="submitting" class="spinner mr-1" aria-hidden="true" />{{ submitting ? '登録処理中…' : '登録して印刷へ' }}
        </button>
      </div>
      <div v-else>
        <p class="mb-2 text-xs text-gray-500">
          {{ selectedEvent
            ? 'フォームを読み込めませんでした。再読み込みできます。'
            : 'イベントを選ぶとフォームが自動で読み込まれます（名簿の列に基づく入力欄が出ます・窓口番号は画面上部に表示）。' }}
        </p>
        <button v-if="selectedEvent" class="btn" @click="loadEvent">再読み込み</button>
      </div>
    </div>

  </div>
</template>