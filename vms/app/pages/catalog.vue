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

// フォームが「既存行の編集」状態か（event_code が catalog に既にあるか）で
// 保存先を明確にする（編集のあとはUpdates、別コードなら新規）。
const editingExisting = computed(() => {
  const code = fCode.value.trim()
  return code !== '' && entries.value.some((e) => e.eventCode === code)
})

// フォームを空にして「新規作成」状態へ戻す
function clearForm() {
  fCode.value = ''
  fSheet.value = ''
  fTitle.value = ''
  fStatus.value = 'open'
  saveMsg.value = ''
  saveOk.value = false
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
    // eventCode はクエリで送る（DELETE body は Nitro readBody が workerd でクラッシュするため）
    const j = await $fetch<{ ok?: boolean; deletedRow?: number }>('/api/catalog', {
      method: 'DELETE',
      query: { eventCode: e.eventCode },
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
      <!-- 1行=1カード。title が折り返して見づらかったり spreadsheet_id がはみ出したり
           するテーブル layout を廃し、スマホでも横スクロールなしで読める構成にした。
           順は event_code → title → spreadsheet_id（省略可）→ status → 操作。 -->
      <div v-if="entries.length" class="flex flex-col gap-2">
        <div v-for="e in entries" :key="e.eventCode" class="rounded border border-gray-200 bg-white p-2">
          <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span class="text-xs font-semibold text-gray-800">{{ e.eventCode }}</span>
            <span
              class="rounded px-1.5 py-0.5 text-[10px]"
              :class="e.status === 'open' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'"
            >{{ e.status || '—' }}</span>
          </div>
          <!-- title は幅いっぱいで自然に折り返す（min-w-0 で flex 内の伸長を防ぐ） -->
          <p class="mt-0.5 break-words text-xs text-gray-700">{{ e.title }}</p>
          <div class="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span v-if="e.spreadsheetId.trim()" class="max-w-[12rem] truncate font-mono text-[10px] text-gray-500">
              {{ e.spreadsheetId }}
            </span>
            <span v-else class="text-[10px] text-gray-400">spreadsheet_id 未設定</span>
            <span class="flex items-center gap-1 whitespace-nowrap">
              <a
                v-if="e.spreadsheetId.trim()"
                :href="sheetUrl(e.spreadsheetId)"
                target="_blank"
                rel="noopener"
                class="btn py-1 px-2 text-[11px]"
              >シートを開く ↗</a>
              <button class="btn py-1 px-2 text-[11px]" @click="editEntry(e)">編集</button>
              <button class="btn py-1 px-2 text-[11px] text-red-600 hover:border-red-500 hover:bg-red-50 hover:text-red-700" @click="removeEntry(e)">削除</button>
            </span>
          </div>
        </div>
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
      <h2 class="mb-2 text-sm font-semibold">行を追加 / 更新</h2>
      <!-- 保存先が「既存行の更新」か「新規追加」かを常に見える化する -->
      <p v-if="editingExisting" class="mb-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">
        既存行を編集中: <strong>{{ fCode.trim() }}</strong> — 保存すると<strong>この行を更新</strong>します
        <button class="btn ml-2 py-1 px-2" @click="clearForm">代わりに新規作成（クリア）</button>
      </p>
      <p v-else-if="fCode.trim()" class="mb-2 text-xs text-gray-500">
        新規登録予定（event_code「{{ fCode.trim() }}」は catalog に未存在 → 保存で<strong>行を追加</strong>します）
      </p>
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