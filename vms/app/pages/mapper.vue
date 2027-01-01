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
// 2026-12-31: ⋯ メニューは UDropdownMenu 化（menuOpen は v-model:open で同期し続ける）。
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

// 2026-12-31: Nuxt UI ネイティブ化（USelect/UCheckboxGroup/UDropdownMenu）用の
// 表示整形 items のみ。データロジック（$fetch・toast・state）は不変。
// 2026-12-31 修正: Reka UI の Select は項目値に空文字列を禁止する
// （'' は「選択をクリアして placeholder を見せる」専用シグナルとして予約）。
// 旧 <option value="">（未選択・未設定）はセンチネル NONE で表現し、
// v-model 層で '' と橋渡しする（データ ref は従来どおり '' のまま＝ロジック不変）。
const NONE = '__none__'
const noneModel = (r: Ref<string>) =>
  computed({ get: () => r.value || NONE, set: (v: string) => (r.value = v === NONE ? '' : v) })
const eventSel = noneModel(selectedEvent)
const numberSel = noneModel(numberColumn)
const keySel = noneModel(keyColumn)
const groupSel = noneModel(groupColumn)
const designSel = noneModel(printDesign)
// イベント選択: 旧 <option> 構成そのまま（「選択してください」は disabled 項目・title 併記）
const eventItems = computed(() => [
  { label: '選択してください', value: NONE, disabled: true },
  // 人が何向けイベントか分かるよう title を併記（code は照合用に残す）
  ...catalogEntries.value.map((e) => ({ label: `${e.eventCode}${e.title ? ` — ${e.title}` : ''}`, value: e.eventCode })),
])
// データシート: シート名そのもの
const sheetItems = computed(() => sheets.value.map((s) => ({ label: s, value: s })))
// 列（選択中のシートの colsOf）: ラベル＝値＝列名
const colItems = computed(() => colsOf(sheetName.value).map((c) => ({ label: c, value: c })))
// 番号列／キー列／グループ列: 先頭は未選択の説明（旧 <option value=""> の文章を label に。値はセンチネル NONE）
const numberItems = computed(() => [{ label: '（未選択）', value: NONE }, ...colItems.value])
const keyItems = computed(() => [{ label: '（番号列を使用）', value: NONE }, ...colItems.value])
const groupItems = computed(() => [{ label: '（未選択 — グループ機能なし）', value: NONE }, ...colItems.value])
// 券面デザイン（P3・2026-12-27）: 空＝未設定（RUNNER 既定）。表示は旧 option と同じ「name（id）」
const designItems = computed(() => [
  { label: '（未設定 — RUNNER 既定のデザインを使用）', value: NONE },
  ...designs.value.map((d) => ({ label: `${d.name || d.id}（${d.id}）`, value: d.id })),
])
// ⋯ メニュー: 外部リンクは { label, href, target }（↗ アイコン自動・項目タップで自動クローズ）。
// イベント未選択時は静的テキスト（type: 'label' の項目）。
const menuItems = computed(() =>
  targetSheetId.value
    ? [{ label: '対象名簿シートを開く', href: sheetUrl(targetSheetId.value), target: '_blank', rel: 'noopener' }]
    : [{ type: 'label', label: 'イベントを選ぶと名簿シートへのリンクが出ます。' }],
)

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
         対象名簿シートを開くは ⋯ メニューへ退避。本体はイベント選択＋列割当フォーム。
         2026-12-31: Nuxt UI ネイティブ化（UDropdownMenu/UFormField/USelect/UCheckboxGroup・
         セマンティックカラー）。⋯ メニューは項目タップ・外側クリックで自動クローズ
         （旧「閉じる」ボタンは廃止）。 -->
    <div class="mb-4 flex items-start justify-between gap-x-3">
      <h1 class="text-xl font-semibold text-highlighted">MAPPER — 列割当</h1>
      <!-- 2027-01-01: ⋯／? をアプリバー（レイアウトの #page-actions）へ Teleport。
           タイトル行の補助アイコンはグローバルナビと同じ高さに集める方針。 -->
      <ClientOnly><Teleport to="#page-actions">
        <div class="flex shrink-0 gap-1">
          <!-- 2027-01-01: 固定幅 w-52 撤廃（itemLabel は truncate のため長いラベルが
               切り捨てられていた）。Nuxt UI 標準の自動伸張に戻す。 -->
          <UDropdownMenu v-model:open="menuOpen" :items="menuItems">
            <UButton variant="ghost" color="neutral" size="xs" :aria-expanded="menuOpen" title="補助操作（名簿シート）">⋯</UButton>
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
    </div>
    <!-- ? ヘルプ（2027-01-01: インラインパネル → UModal・enroll と同じ流儀）。
         ? は恒常トリガー・⋯（操作系）と役割が異なるため統合しない。 -->
    <UModal v-model:open="helpOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">使い方の説明</h3>
          </template>
          <p class="text-sm text-muted">
            catalog のイベントを選び、名簿シートの列を「照合キー・表示・印刷対象」に割当てます。保存先は各名簿の「設定」タブです。
          </p>
          <template #footer>
            <div class="flex justify-end">
              <UButton @click="helpOpen = false">閉じる</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>

    <UCard class="mb-4">
      <!-- 2026-12-31: select → USelect（items は label/value。「選択してください」は
           disabled の空値項目として残す。v-model の挙動は従来どおり） -->
      <UFormField label="イベント（catalog）">
        <USelect v-model="eventSel" :items="eventItems" class="w-full" />
      </UFormField>
      <!-- 2026-12-31: 自作 spinner → UButton :loading（内蔵スピナー）。
           disabled 条件（読み込み中・未選択）は従来どおり明示的に残す。 -->
      <UButton class="mt-2" :loading="loadingEvent" :disabled="loadingEvent || !selectedEvent" @click="loadEvent">
        {{ loadingEvent ? '読み込み中…' : 'ヘッダー・既存設定を読み込む' }}
      </UButton>
    </UCard>

    <UCard v-if="selectedEvent && Object.keys(headersBySheet).length">
      <!-- 2026-12-31: select → USelect／チェックボックス群 → UCheckboxGroup（ラベルは UFormField）。
           シート select の @change="onSheetChange" は維持（USelect は v-model 更新後に
           change をemit するため、旧 <select> と同じタイミングで列を絞り直せる）。
           チェックボックスは旧 flex-wrap 準拠で orientation="horizontal"。 -->
      <div class="flex flex-col gap-3">
        <UFormField label="データシート（参加者名簿のどのタブか）">
          <USelect v-model="sheetName" :items="sheetItems" class="w-full" @change="onSheetChange" />
        </UFormField>

        <UFormField label="番号列（QR/受付番号と照合）">
          <USelect v-model="numberSel" :items="numberItems" class="w-full" />
        </UFormField>

        <UFormField label="キー列（一意キー・空白なら番号列）">
          <USelect v-model="keySel" :items="keyItems" class="w-full" />
        </UFormField>

        <UFormField label="表示列（SCAN の画面に出す列）">
          <UCheckboxGroup v-model="displayColumns" :items="colItems" orientation="horizontal" />
        </UFormField>

        <UFormField label="印刷列（券面に印刷する列）">
          <UCheckboxGroup v-model="printColumns" :items="colItems" orientation="horizontal" />
        </UFormField>

        <!-- 受付画面の絞り込み列（カテゴリ・所属など）・hub が distinct 値をチップ化（2026-12-28 受付機能）。
             空＝チップなし（typeahead・番号入力のみで足りる場合） -->
        <UFormField label="絞り込み列（受付画面で絞る・カテゴリ/所属など→チップ化）">
          <UCheckboxGroup v-model="filterColumns" :items="colItems" orientation="horizontal" />
        </UFormField>

        <!-- グループ（同伴者まとめ）列（2026-12-29）: 同一値の行が1グループ。代表者受付の
             「メンバー1人 → グループ全員」に使用。空＝グループ機能なし（/group は 400） -->
        <UFormField label="グループ列（同伴者まとめ・同一値の行が1グループ）">
          <USelect v-model="groupSel" :items="groupItems" class="w-full" />
        </UFormField>

        <!-- 券面デザイン選択（P3・2026-12-27）: 設定タブの print_design。DESIGNER 作成済みから選ぶ -->
        <UFormField label="券面デザイン（イベントごとに選択・DESIGNER で作成済み）">
          <USelect v-model="designSel" :items="designItems" class="w-full" />
        </UFormField>
      </div>
      <!-- 2026-12-31: .btn-primary＋自作 spinner → UButton（:loading・disabled 条件は従来どおり） -->
      <UButton class="mt-3" :loading="saving" :disabled="saving || !sheetName || !numberColumn" @click="save">
        {{ saving ? '保存中…' : '設定タブへ保存' }}
      </UButton>
    </UCard>
  </div>
</template>