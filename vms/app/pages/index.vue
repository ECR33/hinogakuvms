<script setup lang="ts">
// ランディング（公開）。ログイン済みなら「イベント毎の準備状況＋当日のオペレーション」、
// 未ログインならログインボタンを出す。会員判定は middleware が各操作ページで担保（ここではない）。
// 2026-12-28 メニュー整理 C: イベント単位の準備状況（マッピング/デザイン ✓✗）を
// catalog×mapping から組み立て、イベント別リンク（?event= 事前選択）で「設定へ／当日へ」をつなぐ。
interface CatalogEntry { eventCode: string; title: string; spreadsheetId: string; status: string }
interface EventStatus { eventCode: string; title: string; mappingOk: boolean; designOk: boolean }

const user = useSupabaseUser()
// 2027-01-02: ログイン導線は AuthButtons 共通部品へ（パスキー＋Google）。
// ここ独自の実装だとログアウト後のランディングでパスキー導線が出なかった。

const loggedIn = computed(() => !!user.value)

const loadingConsole = ref(false)
// 読取完了フラグ: 初回は「まだ一度も読んでいない」状態。これが false の間に
// 「open なイベントがありません」を出すと、読込中なのに空だと誤解される（2027-01-02 の指摘）。
const consoleLoaded = ref(false)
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
    consoleLoaded.value = true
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
    <!-- 2027-01-01: h1 をアプリバー（#page-title）へ Teleport。ブランド名（Hinogaku VMS）は
         ヘッダー左に常時表示のため、ページタイトルは「受付管理」に短縮（幅節約）。 -->
    <ClientOnly><Teleport to="#page-title">
      <h1 class="truncate text-sm font-semibold text-highlighted">受付管理</h1>
    </Teleport></ClientOnly>
    <!-- 2027-01-01: ? をアプリバー（レイアウトの #page-actions）へ Teleport。
         タイトル行の補助アイコンはグローバルナビと同じ高さに集める方針。 -->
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
         ? は恒常トリガー（index は ⋯ を持たない）・⋯ と役割が異なるため統合しない。 -->
    <UModal v-model:open="helpOpen">
      <template #content>
        <UCard>
          <template #header>
            <h3 class="text-base font-semibold text-highlighted">使い方の説明</h3>
          </template>
          <p class="text-sm font-semibold text-highlighted">この画面からできること</p>
          <p class="mt-2 text-sm text-muted">
            受付印刷のハブ画面です。イベントごとに準備状況（マッピング・デザイン）を確認でき、各画面へ移動できます。
          </p>
          <p class="mt-2 text-sm text-muted">
            はじめ方は次の流れです。<br />
            1. <strong>catalog メンテ</strong>でイベント（名簿シート）を登録する<br />
            2. <strong>MAPPER</strong>で名簿の列を印刷項目に割り当てる<br />
            3. <strong>デザイナー</strong>で券面デザインを作成し、MAPPER の設定で選ぶ<br />
            4. 当日は<strong>受付</strong>で参加者を探して印刷する
          </p>
          <p class="mt-2 text-sm text-muted">利用にはテナント会員としてログインしている必要があります。</p>
          <template #footer>
            <div class="flex justify-end">
              <UButton @click="helpOpen = false">閉じる</UButton>
            </div>
          </template>
        </UCard>
      </template>
    </UModal>

    <UCard v-if="!loggedIn">
      <p class="mb-3 text-sm text-highlighted">テナント会員としてログインしてください</p>
      <AuthButtons />
    </UCard>

    <div v-else>
      <!-- 2027-01-01: 「ログイン中: メール（再ログイン）」行を廃止。メール表示とログアウトは
           ヘッダーのアカウントドロップダウン（レイアウト）と重複。再ログインもドロップダウンへ統合。 -->
      <!-- イベント毎の準備状況（C・2026-12-28）: 状況表示＋イベント別リンク -->
      <UCard class="mb-4">
        <h2 class="mb-1 text-sm font-semibold text-highlighted">イベントの準備</h2>
        <p class="mb-3 text-xs text-muted">open なイベント毎の準備状況。✗ は未設定です（MAPPER へ設定してください）。</p>

        <!-- 2027-01-02: 読込中はスピナー＋スケルトンを出す（小さな文字だけだと「読み込み中」と
             気づかれず、空欄を「イベントが無い」と誤解されていた）。 -->
        <div v-if="loadingConsole" class="mb-2 flex items-center gap-2 text-xs text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin motion-reduce:animate-none" />
          <span>イベントの準備状況を読み込んでいます…（数十秒かかることがあります）</span>
        </div>
        <template v-if="loadingConsole">
          <USkeleton class="mb-2 h-16 w-full" />
          <USkeleton class="mb-2 h-16 w-full" />
        </template>
        <p v-else-if="consoleError" class="mb-2 text-xs text-error">
          {{ consoleError }}
          <UButton class="ml-2" size="xs" variant="outline" color="neutral" @click="loadConsole">再試行</UButton>
        </p>

        <div v-for="ev in eventStatuses" :key="ev.eventCode" class="mb-2 rounded border border-default bg-muted p-2">
          <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <span class="text-xs font-semibold text-highlighted">
              {{ ev.eventCode }}<span v-if="ev.title" class="ml-1 font-normal text-muted">— {{ ev.title }}</span>
            </span>
            <span class="flex items-center gap-1">
              <UBadge :color="ev.mappingOk ? 'success' : 'error'" variant="subtle" size="xs">
                {{ ev.mappingOk ? 'マッピング ✓' : 'マッピング未設定 ✗' }}
              </UBadge>
              <UBadge :color="ev.designOk ? 'success' : 'neutral'" variant="subtle" size="xs">
                {{ ev.designOk ? 'デザイン ✓' : 'デザイン未選択' }}
              </UBadge>
            </span>
          </div>
          <div class="mt-1 flex flex-wrap gap-1">
            <!-- アプリ内ページへの遷移は同一タブ。外部リンク（↗）はライブラリの自動アイコンに任せる。
                 2026-12-31: UButton(:to) へ（NuxtLink＋自作 .btn の廃止） -->
            <UButton :to="`/mapper?event=${ev.eventCode}`" size="xs" variant="outline" color="neutral">MAPPER で設定</UButton>
            <UButton to="/designer" size="xs" variant="outline" color="neutral">デザイナー</UButton>
            <UButton :to="`/enroll?event=${ev.eventCode}`" size="xs" variant="outline" color="neutral">受付</UButton>
          </div>
        </div>

        <p v-if="consoleLoaded && !consoleError && !eventStatuses.length" class="mb-2 text-xs text-muted">
          open なイベントがありません。<NuxtLink to="/catalog" class="underline">catalog メンテ</NuxtLink> で追加してください。
        </p>

        <!-- 全体ツール（イベント非依存） -->
        <div class="mt-2 flex flex-col gap-2 border-t border-default pt-2">
          <UButton to="/catalog" size="sm" variant="outline" color="neutral" class="justify-start">catalog メンテ（イベント追加・クローズ）</UButton>
          <UButton to="/designer" size="sm" variant="outline" color="neutral" class="justify-start">券面デザイナー（券面デザインを作成）</UButton>
        </div>
      </UCard>

      <!-- 当日のオペレーション -->
      <UCard>
        <h2 class="mb-1 text-sm font-semibold text-highlighted">当日のオペレーション</h2>
        <p class="mb-3 text-xs text-muted">
          当日に行う操作。スキャン受付は hinotike（外部）・印刷は RUNNER（受付PC）が担当します。
        </p>
        <div class="flex flex-col gap-2">
          <UButton to="/enroll" variant="outline" color="neutral" class="justify-start">受付（探して印刷・新規登録）</UButton>
        </div>
      </UCard>
    </div>
  </div>
</template>