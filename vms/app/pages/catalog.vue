<script setup lang="ts">
// catalog メンテ: 一覧＋行の追加/更新（event_code の upsert）＋行の削除。
// 認証（役員）と membership は middleware が担保（このページに到達＝hinogaku 会員）。
// データは /api/catalog（hub /api/ledger/catalog へプロキシ）経由。
interface CatalogEntry {
  eventCode: string
  spreadsheetId: string
  title: string
  status: string
}

const entries = ref<CatalogEntry[]>([])
// catalog 帳簿自身の spreadsheet_id（hub が返す catalogSpreadsheetId）
const catalogSheetId = ref('')
const listMsg = ref('')
const listOk = ref(false)
const saveMsg = ref('')
const saveOk = ref(false)
const saving = ref(false)
const loading = ref(false)

const fCode = ref('')
const fSheet = ref('')
const fTitle = ref('')
const fStatus = ref('open')

// フォームに入力中の spreadsheet_id が有効なら、そのシートを開くボタンを出す
const canOpenFormSheet = computed(() => fSheet.value.trim().length > 10)

function errMsg(e: unknown): string {
  const err = e as { data?: { statusMessage?: string; message?: string }; message?: string }
  return err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? String(e)
}

// spreadsheet_id は「ID 直打ち」も「シート URL 貼り付け」も受ける。
// URL なら /d/<ID> 部分から ID を抽出する（gid 等のクエリ・フラグメントは無視）。
function extractSheetId(input: string): string {
  const m = input.trim().match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/)
  return m ? m[1]! : input.trim()
}

async function loadCatalog() {
  if (loading.value) return
  loading.value = true
  listMsg.value = ''
  try {
    const j = await $fetch<{ entries?: CatalogEntry[]; note?: string; catalogSpreadsheetId?: string }>('/api/catalog')
    entries.value = j.entries ?? []
    catalogSheetId.value = (j.catalogSpreadsheetId ?? '').trim()
    listOk.value = true
    listMsg.value = entries.value.length ? `${entries.value.length} 件のイベント` : (j.note ?? 'catalog に行がありません')
  } catch (e) {
    listOk.value = false
    listMsg.value = `一覧取得失敗: ${errMsg(e)}`
  } finally {
    loading.value = false
  }
}

async function save() {
  saveMsg.value = ''
  saveOk.value = false
  saving.value = true
  // URL を貼った場合は ID に正規化して表示欄にも反映（抽出結果を見せながら保存）
  const sheetId = extractSheetId(fSheet.value)
  fSheet.value = sheetId
  try {
    const j = await $fetch<{ result?: string; entry?: { eventCode: string } }>(
      '/api/catalog',
      {
        method: 'POST',
        body: {
          eventCode: fCode.value.trim(),
          spreadsheetId: sheetId,
          title: fTitle.value.trim(),
          status: fStatus.value,
        },
      },
    )
    saveOk.value = true
    saveMsg.value = `保存完了（${j.result ?? 'ok'}）: ${j.entry?.eventCode ?? ''} → 一覧を再読込します`
    await loadCatalog()
    fCode.value = ''
    fSheet.value = ''
    fTitle.value = ''
  } catch (e) {
    saveOk.value = false
    saveMsg.value = `保存失敗: ${errMsg(e)}`
  } finally {
    saving.value = false
  }
}

// 既存行をフォームへ読み込んで編集する（保存すると event_code 一致で更新される）
function editEntry(e: CatalogEntry) {
  fCode.value = e.eventCode
  fSheet.value = e.spreadsheetId
  fTitle.value = e.title
  fStatus.value = e.status || 'open'
  saveMsg.value = ''
  saveOk.value = false
}

// 行を削除（削除前に確認。成功後に一覧を再読込）
async function removeEntry(e: CatalogEntry) {
  if (!window.confirm(`catalog の行「${e.eventCode}」を削除しますか？\n（名簿シート自体は削除されません）`)) return
  saveMsg.value = ''
  saveOk.value = false
  saving.value = true
  try {
    const j = await $fetch<{ ok?: boolean; deletedRow?: number }>('/api/catalog', {
      method: 'DELETE',
      body: { eventCode: e.eventCode },
    })
    saveOk.value = true
    saveMsg.value = `削除完了: ${e.eventCode}（シート ${j.deletedRow ?? '?'} 行目）→ 一覧を再読込します`
    await loadCatalog()
  } catch (err) {
    saveOk.value = false
    saveMsg.value = `削除失敗: ${errMsg(err)}`
  } finally {
    saving.value = false
  }
}

onMounted(loadCatalog)
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <h1 class="mb-1 text-xl font-semibold">catalog メンテ</h1>
    <p class="mb-4 text-xs text-gray-600">
      イベント（catalog 行）の追加・更新。spreadsheet_id は
      <strong>名簿フラットシートを Google 側で作成し SA グループに編集者共有済み</strong>であることが前提です
      （Sheets API では新規 Spreadsheet を自動作成できません）。
    </p>

    <div class="card mb-4">
      <h2 class="mb-2 text-sm font-semibold">現在の catalog</h2>
      <!-- spreadsheet_id が長い行があるとスマホで横にはみ出すため、表は横スクロールに収める -->
      <div v-if="entries.length" class="overflow-x-auto">
        <table class="w-full text-xs">
        <thead>
          <tr class="bg-gray-100">
            <th class="border p-1 text-left">event_code</th>
            <th class="border p-1 text-left">spreadsheet_id</th>
            <th class="border p-1 text-left">title</th>
            <th class="border p-1 text-left">status</th>
            <th class="border p-1 text-left">シート</th>
            <th class="border p-1 text-left">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in entries" :key="e.eventCode">
            <td class="border p-1">{{ e.eventCode }}</td>
            <td class="border p-1 font-mono">{{ e.spreadsheetId }}</td>
            <td class="border p-1">{{ e.title }}</td>
            <td class="border p-1">{{ e.status }}</td>
            <td class="border p-1 whitespace-nowrap">
              <a v-if="e.spreadsheetId.trim()" :href="sheetUrl(e.spreadsheetId)" target="_blank" rel="noopener" class="text-indigo-600 hover:underline">開く ↗</a>
            </td>
            <td class="border p-1 whitespace-nowrap">
              <button class="btn py-1 px-2" @click="editEntry(e)">編集</button>
              <button class="btn py-1 px-2 ml-1 text-red-600 hover:border-red-500 hover:bg-red-50 hover:text-red-700" @click="removeEntry(e)">削除</button>
            </td>
          </tr>
        </tbody>
        </table>
      </div>
      <p v-if="listMsg" class="mt-2 text-xs" :class="listOk ? 'text-green-700' : 'text-red-700'">{{ listMsg }}</p>
      <button class="btn mt-2" :disabled="loading" @click="loadCatalog">
        <span v-if="loading" class="spinner mr-1" aria-hidden="true" />{{ loading ? '読み込み中…' : '再読込' }}
      </button>
      <a v-if="catalogSheetId" :href="sheetUrl(catalogSheetId)" target="_blank" rel="noopener" class="btn mt-2 ml-2">
        catalog シートを開く ↗
      </a>
    </div>

    <div class="card">
      <h2 class="mb-2 text-sm font-semibold">行を追加 / 更新（event_code 既存なら更新・無ければ追加）</h2>
      <label class="field-label">event_code（英数・ハイフン・アンダースコア）</label>
      <input v-model="fCode" class="field-input" placeholder="例: tfd2026" />
      <label class="field-label">spreadsheet_id（名簿フラットシート。ID・シートURLどちらでもOK — URLは自動でIDを抽出）</label>
      <input v-model="fSheet" class="field-input" placeholder="例: 1lqb65Z5iEJEGEwUN9c0yANXvKEIvTg33qOgg4dBC-UU（または https://docs.google.com/spreadsheets/d/… のURL）" />
      <label class="field-label">title</label>
      <input v-model="fTitle" class="field-input" placeholder="例: トークフォークダンス 受付管理簿" />
      <label class="field-label">status</label>
      <select v-model="fStatus" class="field-input">
        <option value="open">open（受付中）</option>
        <option value="closed">closed（終了）</option>
      </select>
      <a v-if="canOpenFormSheet" :href="sheetUrl(fSheet)" target="_blank" rel="noopener" class="btn mt-2 mr-2">
        spreadsheet_id のシートを開く ↗
      </a>
      <button class="btn-primary mt-2" :disabled="saving" @click="save">
        <span v-if="saving" class="spinner mr-1" aria-hidden="true" />{{ saving ? '保存中…' : '保存' }}
      </button>
      <p v-if="saveMsg" class="mt-2 text-xs" :class="saveOk ? 'text-green-700' : 'text-red-700'">{{ saveMsg }}</p>
    </div>
  </div>
</template>