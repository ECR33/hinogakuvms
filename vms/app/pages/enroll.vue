<script setup lang="ts">
// ENROLL（当日登録）: catalog のイベントを選び、名簿ヘッダーから動的フォームを生成。
// 窓口を入力して登録 → hub が受付番号自動採番・名簿行追加・印刷キュー投入・受付ログ追記。
// 番号列は自動採番（入力無効）。認証（役員）と membership は middleware が担保。
interface CatalogEntry { eventCode: string; title: string; spreadsheetId: string }
interface SheetHeaders { sheet: string; headers: string[] }
interface Mapping { numberColumn?: string; sheetName?: string }

const catalogEntries = ref<CatalogEntry[]>([])
const catalogMsg = ref('')
const catalogOk = ref(false)
const loadingList = ref(false)
const loadingForm = ref(false)

const selectedEvent = ref('')
// 選択中イベントの目標名簿シート（catalog 行の spreadsheet_id から決める）
const targetSheetId = computed(
  () => catalogEntries.value.find((e) => e.eventCode === selectedEvent.value)?.spreadsheetId.trim() ?? '',
)
const currentHeaders = ref<string[]>([])
const numberColumn = ref('')
const formValues = ref<Record<string, string>>({})
const windowNo = ref('')
const formMsg = ref('')
const formOk = ref(false)
const resultMsg = ref('')
const resultOk = ref(false)
const submitting = ref(false)

function errMsg(e: unknown): string {
  const err = e as { data?: { statusMessage?: string; message?: string }; message?: string }
  return err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? String(e)
}

async function loadCatalog() {
  if (loadingList.value) return
  loadingList.value = true
  catalogMsg.value = ''
  try {
    const j = await $fetch<{ entries?: CatalogEntry[] }>('/api/catalog')
    catalogEntries.value = j.entries ?? []
    catalogOk.value = true
    catalogMsg.value = catalogEntries.value.length ? `catalog: ${catalogEntries.value.length} 件` : 'catalog にイベント行がありません'
  } catch (e) {
    catalogOk.value = false
    catalogMsg.value = `catalog 読み込み失敗: ${errMsg(e)}`
  } finally {
    loadingList.value = false
  }
}

async function loadEvent() {
  if (!selectedEvent.value || loadingForm.value) return
  loadingForm.value = true
  formMsg.value = ''
  // マッピング（番号列＋データシート名の特定）
  let sheetNameHint = ''
  try {
    const m = await $fetch<{ mapping?: Mapping }>('/api/mapping', { query: { event: selectedEvent.value } })
    numberColumn.value = m.mapping?.numberColumn ?? ''
    sheetNameHint = m.mapping?.sheetName ?? ''
  } catch {
    /* マッピング未設定でもヘッダーは読む（番号列不明なら hub がエラーを返す） */
  }
  // ヘッダーから動的フォーム生成。
  // 対象シートは「マッピングの sheetName」を優先する。旧実装は headers[0]（＝名簿の
  // 先頭シート）を使っていたが、Google 既定の空「シート1」が先頭だと入力欄が 0 列
  // になりフォームが出なかった（2026-12-26 tfd2026test で実測）。
  // mapping 無しの場合はヘッダーが非空の最初のシートにフォールバック。
  try {
    const j = await $fetch<{ headers?: SheetHeaders[] }>('/api/headers', { query: { event: selectedEvent.value } })
    const all = j.headers ?? []
    const first =
      (sheetNameHint ? all.find((h) => h.sheet === sheetNameHint) : undefined) ??
      all.find((h) => (h.headers ?? []).length > 0)
    if (!first) {
      formOk.value = false
      formMsg.value = 'シートがありません'
      loadingForm.value = false
      return
    }
    currentHeaders.value = first.headers ?? []
    formValues.value = {}
    for (const h of currentHeaders.value) {
      if (h !== numberColumn.value) formValues.value[h] = ''
    }
    formOk.value = true
    formMsg.value = `フォーム準備完了（${currentHeaders.value.length} 列）`
  } catch (e) {
    formOk.value = false
    formMsg.value = `ヘッダー取得失敗: ${errMsg(e)}`
  } finally {
    loadingForm.value = false
  }
}

async function submit() {
  resultMsg.value = ''
  resultOk.value = false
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
    resultOk.value = true
    resultMsg.value = `登録完了: 受付番号 ${j.number ?? ''}${label ? `（${label}）` : ''} → 印刷キュー投入${j.job?.id ? ` [job ${j.job.id.slice(0, 8)}]` : ''}`
    // フォームをクリア（番号列以外・窓口）
    for (const h of currentHeaders.value) {
      if (h !== numberColumn.value) formValues.value[h] = ''
    }
    windowNo.value = ''
  } catch (e) {
    resultOk.value = false
    resultMsg.value = `登録失敗: ${errMsg(e)}`
  } finally {
    submitting.value = false
  }
}

onMounted(loadCatalog)
</script>

<template>
  <div class="mx-auto max-w-2xl">
    <h1 class="mb-1 text-xl font-semibold">ENROLL — 当日登録</h1>
    <p class="mb-4 text-xs text-gray-600">
      事前申込がない参加者をその場で登録します。受付番号は自動採番され、名簿に行を追加して券面を印刷キューに入れます。
    </p>

    <div class="card mb-4">
      <label class="field-label">イベント（catalog）</label>
      <select v-model="selectedEvent" class="field-input">
        <option value="" disabled>選択してください</option>
        <!-- 人が何向けイベントか分かるよう title を併記（code は照合用に残す） -->
        <option v-for="e in catalogEntries" :key="e.eventCode" :value="e.eventCode">
          {{ e.eventCode }}{{ e.title ? ` — ${e.title}` : '' }}
        </option>
      </select>
      <button class="btn mt-2" :disabled="loadingForm || !selectedEvent" @click="loadEvent">
        <span v-if="loadingForm" class="spinner mr-1" aria-hidden="true" />{{ loadingForm ? '読み込み中…' : 'フォームを読み込む' }}
      </button>
      <a v-if="targetSheetId" :href="sheetUrl(targetSheetId)" target="_blank" rel="noopener" class="btn mt-2 ml-2">
        対象名簿シートを開く ↗
      </a>
      <p v-if="catalogMsg" class="mt-2 text-xs" :class="catalogOk ? 'text-green-700' : 'text-red-700'">{{ catalogMsg }}</p>
      <p v-if="formMsg" class="mt-1 text-xs" :class="formOk ? 'text-green-700' : 'text-red-700'">{{ formMsg }}</p>
    </div>

    <div v-if="currentHeaders.length" class="card">
      <div v-for="h in currentHeaders" :key="h" class="mb-3">
        <label class="field-label">{{ h }}<span v-if="h === numberColumn">（自動採番）</span></label>
        <input v-if="h === numberColumn" class="field-input bg-blue-50 text-gray-500" value="（自動採番）" disabled />
        <input v-else v-model="formValues[h]" class="field-input" />
      </div>

      <label class="field-label">窓口</label>
      <input v-model="windowNo" class="field-input" placeholder="例: 1" />

      <button class="btn-primary mt-2" :disabled="submitting || !selectedEvent" @click="submit">
        <span v-if="submitting" class="spinner mr-1" aria-hidden="true" />{{ submitting ? '登録処理中…' : '登録して印刷へ' }}
      </button>
      <p v-if="resultMsg" class="mt-2 text-xs" :class="resultOk ? 'text-green-700' : 'text-red-700'">{{ resultMsg }}</p>
    </div>
  </div>
</template>