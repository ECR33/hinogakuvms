<script setup lang="ts">
// MAPPER: catalog のイベントを選び、名簿シートの列を「照合キー・表示・印刷対象」に割当てる。
// 保存先は各名簿の「設定」タブ（/api/mapping → hub /api/mapping へプロキシ）。
// 認証（役員）と membership は middleware が担保。
// 状態メッセージは共有トースト（2026-12-28 UI 統一・インライン表示はレイアウトを押し永続だった）。
interface CatalogEntry { eventCode: string; title: string; spreadsheetId: string }
interface SheetHeaders { sheet: string; headers: string[] }
interface TicketDesignSummary { id: string; name: string }
interface Mapping {
  sheetName: string
  numberColumn: string
  keyColumn: string
  displayColumns: string[]
  printColumns: string[]
  /** 受付画面の絞り込み列（カテゴリ・所属など）・hub が distinct 値をチップ化。空＝チップなし */
  filterColumns: string[]
  /** グループ（同伴者まとめ）列 — 同一値の行が1グループ。空＝グループ機能なし（2026-12-29） */
  groupColumn: string
  /** 券面デザインの id（設定タブ print_design・P3 2026-12-27）。空＝RUNNER 既定 */
  printDesign?: string
}

const catalogEntries = ref<CatalogEntry[]>([])
const loadingList = ref(false)
const loadingEvent = ref(false)
const toast = useToast()
// ヘルプ＋⋯メニュー（2026-12-30・コンテンツ集中・enroll と同じ流儀）:
// 説明は ? パネルへ、対象名簿シートを開くは ⋯ メニューへ退避。
const helpOpen = ref(false)
const menuOpen = ref(false)

const selectedEvent = ref('')
// 選択中イベントの目標名簿シート（catalog 行の spreadsheet_id から決める）
const targetSheetId = computed(
  () => catalogEntries.value.find((e) => e.eventCode === selectedEvent.value)?.spreadsheetId.trim() ?? '',
)
const headersBySheet = ref<Record<string, string[]>>({})
const sheets = computed(() => Object.keys(headersBySheet.value))
const colsOf = (sheet: string) => headersBySheet.value[sheet] ?? []

// マッピングフォーム
const sheetName = ref('')
const numberColumn = ref('')
const keyColumn = ref('')
const displayColumns = ref<string[]>([])
const printColumns = ref<string[]>([])
// 受付画面の絞り込み列（カテゴリ・所属など）・チップ化。空＝チップなし
const filterColumns = ref<string[]>([])
// グループ（同伴者まとめ）列（2026-12-29）・同一値の行が1グループ。空＝グループ機能なし
const groupColumn = ref('')
// 券面デザイン選択（P3・2026-12-27）: id。空文字＝未設定（RUNNER 既定）
const printDesign = ref('')
const designs = ref<TicketDesignSummary[]>([])
const saving = ref(false)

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
    if (catalogEntries.value.length) toast.add({ title: `catalog: ${catalogEntries.value.length} 件のイベント`, color: 'success', duration: 4000 })
    else toast.add({ title: 'catalog にイベント行がありません', color: 'error', duration: 7000 })
  } catch (e) {
    toast.add({ title: `catalog 読み込み失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    loadingList.value = false
  }
  // デザイン一覧（P3・2026-12-27）: catalog の成否に関わらず別取得。失敗はトーストで明示
  // （黙って握りつぶすと「未設定のみ」に見え、原因の調査ができないため 2026-12-27 に見直した）
  try {
    const d = await $fetch<{ designs?: TicketDesignSummary[] }>('/api/designs')
    designs.value = d.designs ?? []
  } catch (e) {
    toast.add({ title: `デザイン一覧の読み込み失敗: ${errMsg(e)}（ドロップダウンは「未設定」のみになります）`, color: 'error', duration: 7000 })
  }
}

async function loadEvent() {
  if (!selectedEvent.value || loadingEvent.value) return
  loadingEvent.value = true
  // ヘッダー（シート別）
  try {
    const j = await $fetch<{ headers?: SheetHeaders[] }>('/api/headers', { query: { event: selectedEvent.value } })
    headersBySheet.value = {}
    for (const h of j.headers ?? []) headersBySheet.value[h.sheet] = h.headers ?? []
  } catch (e) {
    toast.add({ title: `ヘッダー取得失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
    loadingEvent.value = false
    return
  }
  // 既存マッピング（あれば読み込み・無ければ新規割当）
  let note = ''
  try {
    const m = await $fetch<{ mapping?: Mapping }>('/api/mapping', { query: { event: selectedEvent.value } })
    const mp = m.mapping
    if (mp) {
      if (sheets.value.includes(mp.sheetName)) sheetName.value = mp.sheetName
      const cols = colsOf(sheetName.value)
      if (cols.includes(mp.numberColumn)) numberColumn.value = mp.numberColumn
      if (cols.includes(mp.keyColumn)) keyColumn.value = mp.keyColumn
      displayColumns.value = (mp.displayColumns ?? []).filter((c) => cols.includes(c))
      printColumns.value = (mp.printColumns ?? []).filter((c) => cols.includes(c))
      filterColumns.value = (mp.filterColumns ?? []).filter((c) => cols.includes(c))
      // グループ列（2026-12-29）: 存在し現行列にあるときだけ復元・それ以外は空（未設定）
      groupColumn.value = typeof mp.groupColumn === 'string' && cols.includes(mp.groupColumn) ? mp.groupColumn : ''
      // 券面デザインの選択を復元（P3・2026-12-27。未設定は空＝「未設定」が選択状態）
      printDesign.value = mp.printDesign ?? ''
      note = '（既存設定を読み込みました）'
    }
  } catch {
    /* 既存設定なし＝新規割当 */
  }
  if (!sheetName.value && sheets.value.length) sheetName.value = sheets.value[0]!
  const cols = colsOf(sheetName.value)
  if (!cols.includes(numberColumn.value)) numberColumn.value = ''
  if (!cols.includes(keyColumn.value)) keyColumn.value = ''
  toast.add({ title: `シート ${sheets.value.length} 件・列読込済${note}`, color: 'success', duration: 4000 })
  loadingEvent.value = false
}

function onSheetChange() {
  const cols = colsOf(sheetName.value)
  displayColumns.value = displayColumns.value.filter((c) => cols.includes(c))
  printColumns.value = printColumns.value.filter((c) => cols.includes(c))
  filterColumns.value = filterColumns.value.filter((c) => cols.includes(c))
  if (!cols.includes(groupColumn.value)) groupColumn.value = ''
  if (!cols.includes(numberColumn.value)) numberColumn.value = ''
  if (!cols.includes(keyColumn.value)) keyColumn.value = ''
}

async function save() {
  saving.value = true
  try {
    await $fetch<{ ok?: boolean }>('/api/mapping', {
      method: 'POST',
      query: { event: selectedEvent.value },
      body: {
        mapping: {
          sheetName: sheetName.value,
          numberColumn: numberColumn.value,
          keyColumn: keyColumn.value || numberColumn.value,
          displayColumns: displayColumns.value,
          printColumns: printColumns.value,
          // 受付画面の絞り込み列（カテゴリ・所属など）: 空＝チップなし。hub 側で正規化
          filterColumns: filterColumns.value,
          // グループ（同伴者まとめ）列（2026-12-29）: 空＝グループ機能なし。hub 側で正規化
          groupColumn: groupColumn.value,
          // 券面デザイン（P3・2026-12-27）: 空＝未設定（RUNNER 既定）。hub 側で正規化
          printDesign: printDesign.value,
        },
      },
    })
    toast.add({ title: '保存しました（名簿の「設定」タブ）', color: 'success', duration: 4000 })
  } catch (e) {
    toast.add({ title: `保存失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    saving.value = false
  }
}

const route = useRoute()
// ?event=<code> でそのイベントを事前選択＋自動読込（2026-12-28 メニュー整理 C・
// トップページ コンソールのイベント別リンクから直接このイベントの設定へ）。
onMounted(async () => {
  await loadCatalog()
  const qe = route.query.event
  if (qe && catalogEntries.value.some((e) => e.eventCode === String(qe))) {
    selectedEvent.value = String(qe)
    await loadEvent()
  }
})
</script>

<template>
  <div class="mx-auto max-w-2xl">
    <!-- タイトル行（2026-12-30・コンテンツ集中）: 説明は ?（ヘルプ）へ、
         対象名簿シートを開くは ⋯ メニューへ退避。本体はイベント選択＋列割当フォーム。 -->
    <div class="mb-4 flex items-start justify-between gap-x-3">
      <h1 class="text-xl font-semibold text-gray-900">MAPPER — 列割当</h1>
      <div class="flex shrink-0 gap-1">
        <button
          class="btn px-2 py-1"
          :aria-expanded="menuOpen"
          title="補助操作（名簿シート）"
          @click="menuOpen = !menuOpen"
        >⋯</button>
        <button
          class="btn px-2 py-1"
          :aria-expanded="helpOpen"
          title="使い方の説明"
          @click="helpOpen = !helpOpen"
        >?</button>
      </div>
    </div>
    <div v-if="menuOpen" class="card mb-4">
      <div class="flex flex-col gap-2">
        <a
          v-if="targetSheetId"
          :href="sheetUrl(targetSheetId)"
          target="_blank"
          rel="noopener"
          class="btn text-left"
          @click="menuOpen = false"
        >対象名簿シートを開く ↗</a>
        <p v-else class="text-xs text-gray-500">イベントを選ぶと名簿シートへのリンクが出ます。</p>
        <button class="btn text-left" @click="menuOpen = false">閉じる</button>
      </div>
    </div>
    <div v-if="helpOpen" class="card mb-4">
      <p class="text-xs text-gray-600">
        catalog のイベントを選び、名簿シートの列を「照合キー・表示・印刷対象」に割当てます。保存先は各名簿の「設定」タブです。
      </p>
      <button class="btn mt-2" @click="helpOpen = false">閉じる</button>
    </div>

    <div class="card mb-4">
      <label class="field-label">イベント（catalog）</label>
      <select v-model="selectedEvent" class="field-input">
        <option value="" disabled>選択してください</option>
        <!-- 人が何向けイベントか分かるよう title を併記（code は照合用に残す） -->
        <option v-for="e in catalogEntries" :key="e.eventCode" :value="e.eventCode">
          {{ e.eventCode }}{{ e.title ? ` — ${e.title}` : '' }}
        </option>
      </select>
      <button class="btn mt-2" :disabled="loadingEvent || !selectedEvent" @click="loadEvent">
        <span v-if="loadingEvent" class="spinner mr-1" aria-hidden="true" />{{ loadingEvent ? '読み込み中…' : 'ヘッダー・既存設定を読み込む' }}
      </button>
    </div>

    <div v-if="selectedEvent && Object.keys(headersBySheet).length" class="card">
      <label class="field-label">データシート（参加者名簿のどのタブか）</label>
      <select v-model="sheetName" class="field-input" @change="onSheetChange">
        <option v-for="s in sheets" :key="s" :value="s">{{ s }}</option>
      </select>

      <label class="field-label">番号列（QR/受付番号と照合）</label>
      <select v-model="numberColumn" class="field-input">
        <option value="">（未選択）</option>
        <option v-for="c in colsOf(sheetName)" :key="c" :value="c">{{ c }}</option>
      </select>

      <label class="field-label">キー列（一意キー・空白なら番号列）</label>
      <select v-model="keyColumn" class="field-input">
        <option value="">（番号列を使用）</option>
        <option v-for="c in colsOf(sheetName)" :key="c" :value="c">{{ c }}</option>
      </select>

      <label class="field-label">表示列（SCAN の画面に出す列）</label>
      <div class="flex flex-wrap gap-2">
        <label v-for="c in colsOf(sheetName)" :key="c" class="flex items-center gap-1 text-xs">
          <input type="checkbox" :value="c" v-model="displayColumns" />
          <span>{{ c }}</span>
        </label>
      </div>

      <label class="field-label mt-3">印刷列（券面に印刷する列）</label>
      <div class="flex flex-wrap gap-2">
        <label v-for="c in colsOf(sheetName)" :key="c" class="flex items-center gap-1 text-xs">
          <input type="checkbox" :value="c" v-model="printColumns" />
          <span>{{ c }}</span>
        </label>
      </div>

      <!-- 受付画面の絞り込み列（カテゴリ・所属など）・hub が distinct 値をチップ化（2026-12-28 受付機能）。
           空＝チップなし（typeahead・番号入力のみで足りる場合） -->
      <label class="field-label mt-3">絞り込み列（受付画面で絞る・カテゴリ/所属など→チップ化）</label>
      <div class="flex flex-wrap gap-2">
        <label v-for="c in colsOf(sheetName)" :key="c" class="flex items-center gap-1 text-xs">
          <input type="checkbox" :value="c" v-model="filterColumns" />
          <span>{{ c }}</span>
        </label>
      </div>

      <!-- グループ（同伴者まとめ）列（2026-12-29）: 同一値の行が1グループ。代表者受付の
           「メンバー1人 → グループ全員」に使用。空＝グループ機能なし（/group は 400） -->
      <label class="field-label mt-3">グループ列（同伴者まとめ・同一値の行が1グループ）</label>
      <select v-model="groupColumn" class="field-input">
        <option value="">（未選択 — グループ機能なし）</option>
        <option v-for="c in colsOf(sheetName)" :key="c" :value="c">{{ c }}</option>
      </select>

      <!-- 券面デザイン選択（P3・2026-12-27）: 設定タブの print_design。DESIGNER 作成済みから選ぶ -->
      <label class="field-label mt-3">券面デザイン（イベントごとに選択・DESIGNER で作成済み）</label>
      <select v-model="printDesign" class="field-input">
        <option value="">（未設定 — RUNNER 既定のデザインを使用）</option>
        <option v-for="d in designs" :key="d.id" :value="d.id">{{ d.name || d.id }}（{{ d.id }}）</option>
      </select>

      <button class="btn-primary mt-3" :disabled="saving || !sheetName || !numberColumn" @click="save">
        <span v-if="saving" class="spinner mr-1" aria-hidden="true" />{{ saving ? '保存中…' : '設定タブへ保存' }}
      </button>
    </div>
  </div>
</template>