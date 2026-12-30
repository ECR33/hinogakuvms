<script setup lang="ts">
// ランディング（公開）。ログイン済みなら「イベント毎の準備状況＋当日のオペレーション」、
// 未ログインならログインボタンを出す。会員判定は middleware が各操作ページで担保（ここではない）。
// 2026-12-28 メニュー整理 C: イベント単位の準備状況（マッピング/デザイン ✓✗）を
// catalog×mapping から組み立て、イベント別リンク（?event= 事前選択）で「設定へ／当日へ」をつなぐ。
interface CatalogEntry { eventCode: string; title: string; spreadsheetId: string; status: string }
interface EventStatus { eventCode: string; title: string; mappingOk: boolean; designOk: boolean }

const user = useSupabaseUser()
const { busy, login } = useGoogleLogin()

const email = computed(() => user.value?.email ?? '')
const loggedIn = computed(() => !!user.value)

const loadingConsole = ref(false)
const consoleError = ref('')
const eventStatuses = ref<EventStatus[]>([])
// ヘルプ（2026-12-30・コンテンツ集中・enroll と同じ流儀）: 冒頭の説明文は普段非表示、? で開閉。
const helpOpen = ref(false)

function errMsg(e: unknown): string {
  const err = e as { data?: { statusMessage?: string; message?: string }; message?: string }
  return err?.data?.statusMessage ?? err?.data?.message ?? err?.message ?? String(e)
}

// イベント毎の準備状況: open イベント × mapping（設定済みか・printDesign 選択済みか）
async function loadConsole() {
  if (!loggedIn.value || loadingConsole.value) return
  loadingConsole.value = true
  consoleError.value = ''
  try {
    const j = await $fetch<{ entries?: CatalogEntry[] }>('/api/catalog')
    const open = (j.entries ?? []).filter((e) => e.status === 'open' || !e.status)
    eventStatuses.value = await Promise.all(
      open.map(async (e) => {
        try {
          const m = await $fetch<{ mapping?: { printDesign?: string } | null }>('/api/mapping', { query: { event: e.eventCode } })
          const mp = m.mapping
          return { eventCode: e.eventCode, title: e.title ?? '', mappingOk: !!mp, designOk: !!(mp?.printDesign) }
        } catch {
          // mapping 未設定（404/400 等）は「未設定」として表示（1イベントでも全体は落とさない）
          return { eventCode: e.eventCode, title: e.title ?? '', mappingOk: false, designOk: false }
        }
      }),
    )
  } catch (e) {
    consoleError.value = `準備状況の読み込みに失敗しました: ${errMsg(e)}`
  } finally {
    loadingConsole.value = false
  }
}

onMounted(() => {
  if (loggedIn.value) loadConsole()
})
// 後からログイン（セッション復元）した場合も準備状況を取り直す
watch(loggedIn, (v) => {
  if (v) loadConsole()
})
</script>

<template>
  <div class="mx-auto max-w-2xl pt-10">
    <!-- タイトル行（2026-12-30・コンテンツ集中）: 説明文は ?（ヘルプ）パネルへ退避 -->
    <div class="mb-4 flex items-start justify-between gap-x-3">
      <h1 class="text-xl font-semibold text-gray-900">Hinogaku VMS — 受付管理（役員）</h1>
      <button
        class="btn px-2 py-1"
        :aria-expanded="helpOpen"
        title="使い方の説明"
        @click="helpOpen = !helpOpen"
      >?</button>
    </div>
    <div v-if="helpOpen" class="card mb-4">
      <p class="text-xs text-gray-600">
        slack2mail と同じ認証基盤（Google アカウント）でログインします。データは hinogaku テナント固定です。
      </p>
      <button class="btn mt-2" @click="helpOpen = false">閉じる</button>
    </div>

    <div v-if="!loggedIn" class="card">
      <p class="mb-3 text-sm text-gray-700">役員としてログインしてください</p>
      <button class="btn-primary" :disabled="busy" @click="login">
        <span v-if="busy" class="spinner mr-1" aria-hidden="true" />{{ busy ? 'ログイン処理中…' : 'Google でログイン' }}
      </button>
    </div>

    <div v-else>
      <p class="mb-4 text-sm text-gray-700">
        ログイン中: <span class="font-semibold">{{ email }}</span>
        <NuxtLink to="/login" class="ml-2 text-xs text-gray-500 underline">（再ログイン）</NuxtLink>
      </p>

      <!-- イベント毎の準備状況（C・2026-12-28）: 状況表示＋イベント別リンク -->
      <div class="card mb-4">
        <h2 class="mb-1 text-sm font-semibold text-gray-800">イベントの準備</h2>
        <p class="mb-3 text-xs text-gray-500">open なイベント毎の準備状況。✗ は未設定です（MAPPER へ設定してください）。</p>

        <p v-if="loadingConsole" class="mb-2 text-xs text-gray-500">
          <span class="spinner mr-1" aria-hidden="true" />準備状況を確認しています…
        </p>
        <p v-else-if="consoleError" class="mb-2 text-xs text-red-700">
          {{ consoleError }}
          <button class="btn ml-2 py-1 px-2 text-[11px]" @click="loadConsole">再試行</button>
        </p>

        <div v-for="ev in eventStatuses" :key="ev.eventCode" class="mb-2 rounded border border-gray-200 p-2">
          <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span class="text-xs font-semibold text-gray-800">
              {{ ev.eventCode }}<span v-if="ev.title" class="ml-1 font-normal text-gray-500">— {{ ev.title }}</span>
            </span>
            <span class="flex items-center gap-1">
              <span
                class="rounded px-1.5 py-0.5 text-[10px]"
                :class="ev.mappingOk ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'"
              >{{ ev.mappingOk ? 'マッピング ✓' : 'マッピング未設定 ✗' }}</span>
              <span
                class="rounded px-1.5 py-0.5 text-[10px]"
                :class="ev.designOk ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'"
              >{{ ev.designOk ? 'デザイン ✓' : 'デザイン未選択' }}</span>
            </span>
          </div>
          <div class="mt-1 flex flex-wrap gap-1">
            <!-- アプリ内ページへの遷移は同一タブ（矢印なし）。↗ は「別タブで開く外部リンク」
                 （Google Spreadsheet 等）专用の印として統一（2026-12-28 ユーザー指摘で不統一を修正） -->
            <NuxtLink :to="`/mapper?event=${ev.eventCode}`" class="btn py-1 px-2 text-[11px]">MAPPER で設定</NuxtLink>
            <NuxtLink to="/designer" class="btn py-1 px-2 text-[11px]">デザイナー</NuxtLink>
            <NuxtLink :to="`/enroll?event=${ev.eventCode}`" class="btn py-1 px-2 text-[11px]">受付</NuxtLink>
          </div>
        </div>

        <p v-if="!loadingConsole && !consoleError && !eventStatuses.length" class="mb-2 text-xs text-gray-500">
          open なイベントがありません。<NuxtLink to="/catalog" class="underline">catalog メンテ</NuxtLink> で追加してください。
        </p>

        <!-- 全体ツール（イベント非依存） -->
        <div class="mt-2 flex flex-col gap-2 border-t pt-2">
          <NuxtLink to="/catalog" class="btn text-left text-[11px]">catalog メンテ（イベント追加・クローズ）</NuxtLink>
          <NuxtLink to="/designer" class="btn text-left text-[11px]">券面デザイナー（券面デザインを作成）</NuxtLink>
        </div>
      </div>

      <!-- 当日のオペレーション -->
      <div class="card">
        <h2 class="mb-1 text-sm font-semibold text-gray-800">当日のオペレーション</h2>
        <p class="mb-3 text-xs text-gray-500">
          当日に行う操作。スキャン受付は hinotike（外部）・印刷は RUNNER（受付PC）が担当します。
        </p>
        <div class="flex flex-col gap-2">
          <NuxtLink to="/enroll" class="btn text-left">受付（探して印刷・新規登録）</NuxtLink>
        </div>
      </div>
    </div>
  </div>
</template>