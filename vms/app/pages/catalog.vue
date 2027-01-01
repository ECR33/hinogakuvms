<script setup lang="ts">
// catalog メンテ: 一覧＋行の追加/更新（event_code の upsert）＋行の削除。
// 認証（役員）と membership は middleware が担保（このページに到達＝hinogaku 会員）。
// データは /api/catalog（hub /api/ledger/catalog へプロキシ）経由。
// 状態メッセージは共有トースト（2026-12-28 UI 統一・インライン表示はレイアウトを押し永続だった）。
interface CatalogEntry {
  eventCode: string
  spreadsheetId: string
  title: string
  status: string
}

const entries = ref<CatalogEntry[]>([])
// catalog 帳簿自身の spreadsheet_id（hub が返す catalogSpreadsheetId）
const catalogSheetId = ref('')
const saving = ref(false)
const loading = ref(false)
const toast = useToast()
// ヘルプ＋⋯メニュー（2026-12-30・コンテンツ集中・enroll と同じ流儀）:
// 前提説明は ? パネルへ、再読込・catalog シートを開くは ⋯ メニューへ退避。
// 2026-12-31: ⋯ メニューは UDropdownMenu 化（menuOpen は v-model:open で同期し続ける）。
const helpOpen = ref(false)
const menuOpen = ref(false)

const fCode = ref('')
const fSheet = ref('')
const fTitle = ref('')
const fStatus = ref('open')

// フォームに入力中の spreadsheet_id が有効なら、そのシートを開くボタンを出す
const canOpenFormSheet = computed(() => fSheet.value.trim().length > 10)

// 2026-12-31: Nuxt UI ネイティブ化用の表示整形のみ（データロジックは不変）。
// status select の USelect items（旧 <option> のラベルをそのまま label に）
const statusItems = [
  { label: 'open（受付中）', value: 'open' },
  { label: 'closed（終了）', value: 'closed' },
]
// ⋯ メニューの UDropdownMenu items。外部リンクは { label, href, target }
//（↗ アイコンと rel はライブラリ側。項目タップで自動クローズするため旧「閉じる」は不要）。
const menuItems = computed(() => [
  { label: 'catalog を再読込', disabled: loading.value, onSelect: () => { loadCatalog() } },
  ...(catalogSheetId.value
    ? [{ label: 'catalog シートを開く', href: sheetUrl(catalogSheetId.value), target: '_blank', rel: 'noopener' }]
    : []),
])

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
}

async function loadCatalog() {
  if (loading.value) return
  loading.value = true
  try {
    const j = await $fetch<{ entries?: CatalogEntry[]; note?: string; catalogSpreadsheetId?: string }>('/api/catalog')
    entries.value = j.entries ?? []
    catalogSheetId.value = (j.catalogSpreadsheetId ?? '').trim()
    if (entries.value.length) toast.add({ title: `${entries.value.length} 件のイベント`, color: 'success', duration: 4000 })
    else toast.add({ title: j.note ?? 'catalog に行がありません', color: 'error', duration: 7000 })
  } catch (e) {
    toast.add({ title: `一覧取得失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
  } finally {
    loading.value = false
  }
}

async function save() {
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
    toast.add({ title: `保存完了（${j.result ?? 'ok'}）: ${j.entry?.eventCode ?? ''}`, color: 'success', duration: 4000 })
    await loadCatalog()
    fCode.value = ''
    fSheet.value = ''
    fTitle.value = ''
  } catch (e) {
    toast.add({ title: `保存失敗: ${errMsg(e)}`, color: 'error', duration: 7000 })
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
}

// 行を削除（2027-01-01: window.confirm → UModal 確認ダイアログ。削除処理本体は不変）
const delTarget = ref<CatalogEntry | null>(null)
const delOpen = computed({
  get: () => delTarget.value !== null,
  set: (v: boolean) => { if (!v) delTarget.value = null },
})
function askRemoveEntry(e: CatalogEntry) {
  delTarget.value = e
}
async function confirmRemoveEntry() {
  const e = delTarget.value
  delTarget.value = null
  if (!e) return
  saving.value = true
  try {
    // eventCode はクエリで送る（DELETE body は Nitro readBody が workerd でクラッシュするため）
    const j = await $fetch<{ ok?: boolean; deletedRow?: number }>('/api/catalog', {
      method: 'DELETE',
      query: { eventCode: e.eventCode },
    })
    toast.add({ title: `削除完了: ${e.eventCode}（シート ${j.deletedRow ?? '?'} 行目）`, color: 'success', duration: 4000 })
    await loadCatalog()
  } catch (err) {
    toast.add({ title: `削除失敗: ${errMsg(err)}`, color: 'error', duration: 7000 })
  } finally {
    saving.value = false
  }
}

onMounted(loadCatalog)
</script>

<template>
  <div class="mx-auto max-w-3xl">
    <!-- タイトル行（2026-12-30・コンテンツ集中）: 前提説明は ?（ヘルプ）へ、
         再読込・catalog シートを開くは ⋯ メニューへ退避（普段は目につかない）。
         2026-12-31: Nuxt UI ネイティブ化（UDropdownMenu/UCard/UBadge・セマンティックカラー）。
         ⋯ メニューは項目タップ・外側クリックで自動クローズ（旧「閉じる」ボタンは廃止）。 -->
    <div class="mb-4 flex items-start justify-between gap-x-3">
      <h1 class="text-xl font-semibold text-highlighted">catalog メンテ</h1>
      <!-- 2027-01-01: ⋯／? をアプリバー（レイアウトの #page-actions）へ Teleport。
           タイトル行の補助アイコンはグローバルナビと同じ高さに集める方針。 -->
      <ClientOnly><Teleport to="#page-actions">
        <div class="flex shrink-0 gap-1">
          <!-- 2027-01-01: 固定幅 w-52 撤廃（itemLabel は truncate のため長いラベルが
               切り捨てられていた）。Nuxt UI 標準の自動伸張に戻す。 -->
          <UDropdownMenu v-model:open="menuOpen" :items="menuItems">
            <UButton variant="ghost" color="neutral" size="xs" :aria-expanded="menuOpen" title="補助操作（再読込・catalog シート）">⋯</UButton>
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
          <p class="text-sm font-semibold text-highlighted">イベント（catalog 行）の追加・更新</p>
          <p class="mt-2 text-sm text-muted">
            spreadsheet_id は Google 側で作成済みのSpreadsheet(名簿シート)を設定してください。このシステムのGoogleサービスアカウントにて編集できるように設定しておいてください。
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
      <h2 class="mb-2 text-sm font-semibold text-highlighted">現在の catalog</h2>
      <!-- 1行=1カード。title が折り返して見づらかったり spreadsheet_id がはみ出したり
           するテーブル layout を廃し、スマホでも横スクロールなしで読める構成にした。
           順は event_code → title → spreadsheet_id（省略可）→ status → 操作。
           2026-12-31: ステータス pill は UBadge、操作は UButton（外部リンクの ↗ は自動アイコン）へ。 -->
      <div v-if="entries.length" class="flex flex-col gap-2">
        <div v-for="e in entries" :key="e.eventCode" class="rounded border border-default bg-muted p-2">
          <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span class="text-xs font-semibold text-highlighted">{{ e.eventCode }}</span>
            <UBadge :color="e.status === 'open' ? 'success' : 'neutral'" variant="subtle" size="xs">
              {{ e.status || '—' }}
            </UBadge>
          </div>
          <!-- title は幅いっぱいで自然に折り返す（min-w-0 で flex 内の伸長を防ぐ） -->
          <p class="mt-0.5 break-words text-xs text-highlighted">{{ e.title }}</p>
          <div class="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span v-if="e.spreadsheetId.trim()" class="max-w-[12rem] truncate font-mono text-[10px] text-muted">
              {{ e.spreadsheetId }}
            </span>
            <span v-else class="text-[10px] text-toned">spreadsheet_id 未設定</span>
            <span class="flex items-center gap-1 whitespace-nowrap">
              <UButton
                v-if="e.spreadsheetId.trim()"
                :href="sheetUrl(e.spreadsheetId)"
                target="_blank"
                rel="noopener"
                size="xs"
                variant="outline"
                color="neutral"
              >シートを開く</UButton>
              <UButton size="xs" variant="outline" color="neutral" @click="editEntry(e)">編集</UButton>
              <!-- 削除（危険操作）: color="error" outline。確認は 2027-01-01 に UModal 化（window.confirm 廃止） -->
              <UButton color="error" variant="outline" size="xs" @click="askRemoveEntry(e)">削除</UButton>
            </span>
          </div>
        </div>
      </div>
    </UCard>

    <UCard>
      <h2 class="mb-2 text-sm font-semibold text-highlighted">行を追加 / 更新</h2>
      <!-- 保存先が「既存行の更新」か「新規追加」かを常に見える化する -->
      <!-- 2026-12-31: 旧 bg-amber 警告バナー → UAlert color="warning" variant="subtle"（本文は description slot） -->
      <UAlert v-if="editingExisting" color="warning" variant="subtle" class="mb-2">
        <template #description>
          既存行を編集中: <strong>{{ fCode.trim() }}</strong> — 保存すると<strong>この行を更新</strong>します
          <UButton class="ml-2" size="xs" variant="outline" color="neutral" @click="clearForm">代わりに新規作成（クリア）</UButton>
        </template>
      </UAlert>
      <p v-else-if="fCode.trim()" class="mb-2 text-xs text-muted">
        新規登録予定（event_code「{{ fCode.trim() }}」は catalog に未存在 → 保存で<strong>行を追加</strong>します）
      </p>
      <!-- 2026-12-31: 旧 .field-label/.field-input → UFormField＋UInput/USelect（間隔は gap-3 で維持） -->
      <div class="flex flex-col gap-3">
        <UFormField label="event_code（英数・ハイフン・アンダースコア）">
          <UInput v-model="fCode" placeholder="例: tfd2026" />
        </UFormField>
        <UFormField label="spreadsheet_id（名簿フラットシート。ID・シートURLどちらでもOK — URLは自動でIDを抽出）">
          <UInput v-model="fSheet" placeholder="例: 1lqb65Z5iEJEGEwUN9c0yANXvKEIvTg33qOgg4dBC-UU（または https://docs.google.com/spreadsheets/d/… のURL）" />
        </UFormField>
        <UFormField label="title">
          <UInput v-model="fTitle" placeholder="例: トークフォークダンス 受付管理簿" />
        </UFormField>
        <UFormField label="status">
          <USelect v-model="fStatus" :items="statusItems" class="w-full" />
        </UFormField>
      </div>
      <!-- 2026-12-31: 旧 .btn/.btn-primary＋自作 spinner → UButton（:loading で内蔵スピナー）。
           外部リンクは ↗ を自動アイコンに任せる（手書き ↗ は削除）。 -->
      <div class="mt-2 flex flex-wrap gap-2">
        <UButton v-if="canOpenFormSheet" :href="sheetUrl(fSheet)" target="_blank" rel="noopener" variant="outline" color="neutral">
          spreadsheet_id のシートを開く
        </UButton>
        <UButton :loading="saving" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存' }}</UButton>
      </div>
    </UCard>

    <!-- 2027-01-01: 削除確認ダイアログ（window.confirm → UModal・Nuxt UI）。
         overlay/セーフエリア/focus はライブラリ委譲。OK で confirmRemoveEntry（処理本体は不変） -->
    <UModal v-model:open="delOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">catalog の行を削除</h3>
          </template>
          <p class="text-sm text-muted">
            「{{ delTarget?.eventCode }}」を削除しますか？<br />
            （名簿シート自体は削除されません）
          </p>
          <template #footer>
            <div class="flex justify-end gap-2">
              <UButton variant="outline" color="neutral" @click="delOpen = false">キャンセル</UButton>
              <UButton color="error" :loading="saving" @click="confirmRemoveEntry">削除</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>
  </div>
</template>