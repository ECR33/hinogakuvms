<script setup lang="ts">
// 共通レイアウト（Nuxt UI ネイティブ再構築・2026-12-31）:
//  - ヘッダー／ナビ／モバイルドロワー／下部タブを Nuxt UI コンポーネント＋ダーク対応で構築。
//  - モバイルメニューは Nuxt UI の UDrawer（トリガー＝「メニュー」ボタン、パネルは #content）。
//    open は v-model で管理し、下部タブの「メニュー」からも開ける。リンククリックで閉じる。
//  - 下部タブは position:fixed のまま（Nuxt UI に該当コンポーネントなし）。fixed が document
//    基準で解決される環境での画面外消失対策は useViewportPin をタブバーのみ継続使用。
//  - ログアウトは signOut 後に full reload（location.assign）して in-memory セッションも消す。
const user = useSupabaseUser()
const supabase = useSupabaseClient()
const menuOpen = ref(false)

async function logout() {
  await supabase.auth.signOut()
  window.location.assign('/')
}

// 下部タブのビューポートピン留め（fixed が document 基準の環境対策）。
const { pinBottom } = useViewportPin()
watch(
  user,
  (u) => {
    if (!u) return
    nextTick(() => {
      const el = document.querySelector('.bottom-tabbar')
      if (el) pinBottom(el as HTMLElement, 0)
    })
  },
  { immediate: true },
)
</script>

<template>
  <div class="min-h-screen bg-gray-50 dark:bg-gray-900">
    <header class="border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-4 py-2">
      <div class="flex items-center justify-between gap-x-3">
        <NuxtLink to="/" class="whitespace-nowrap text-sm font-semibold text-gray-800 dark:text-gray-100">
          Hinogaku VMS
        </NuxtLink>

        <!-- デスクトップ（sm 以上）: 横並びナビ＋メール＋ログアウト -->
        <div v-if="user" class="hidden items-center gap-x-3 sm:flex">
          <nav class="flex items-center gap-x-2">
            <NuxtLink to="/" class="nav-link">ホーム</NuxtLink>
            <!-- 「準備／当日」でグループ化: 準備＝作成・割当・デザイン ／ 当日＝受付 -->
            <span class="nav-group-label">準備</span>
            <span class="flex items-center gap-x-2">
              <NuxtLink to="/catalog" class="nav-link">catalog</NuxtLink>
              <NuxtLink to="/mapper" class="nav-link">MAPPER</NuxtLink>
              <NuxtLink to="/designer" class="nav-link">券面デザイナー</NuxtLink>
            </span>
            <span class="nav-group-label">当日</span>
            <span class="flex items-center gap-x-2">
              <NuxtLink to="/enroll" class="nav-link">受付</NuxtLink>
            </span>
          </nav>
          <span class="max-w-[14rem] truncate text-xs text-gray-600 dark:text-gray-400">{{ user.email }}</span>
          <UButton size="xs" variant="outline" color="neutral" @click="logout">ログアウト</UButton>
        </div>

        <!-- モバイル（sm 未満）: UDrawer。トリガー（default slot）＝「メニュー」ボタン。
             v-model:open で下部タブの「メニュー」からも開閉を制御。 -->
        <UDrawer v-if="user" v-model:open="menuOpen" class="sm:hidden">
          <UButton size="xs" variant="outline" color="neutral">メニュー</UButton>
          <template #content>
            <p class="mb-3 truncate text-xs text-gray-500 dark:text-gray-400">{{ user?.email }}</p>
            <!-- リンククリックでドロワーを閉じる（バブルアップで一括） -->
            <div class="flex flex-col gap-1" @click="menuOpen = false">
              <NuxtLink to="/" class="drawer-link">ホーム</NuxtLink>
              <span class="nav-group-label mt-1">準備</span>
              <NuxtLink to="/catalog" class="drawer-link">catalog</NuxtLink>
              <NuxtLink to="/mapper" class="drawer-link">MAPPER</NuxtLink>
              <NuxtLink to="/designer" class="drawer-link">券面デザイナー</NuxtLink>
              <span class="nav-group-label mt-1">当日</span>
              <NuxtLink to="/enroll" class="drawer-link">受付</NuxtLink>
            </div>
            <UButton class="mt-4 w-full" variant="outline" color="neutral" @click="logout">ログアウト</UButton>
          </template>
        </UDrawer>
      </div>
    </header>

    <!-- モバイル下部固定タブ（ログイン中のみ）: 受付（当日の即時アクセス）／メニュー（ドロワーを開く） -->
    <nav v-if="user" class="bottom-tabbar">
      <NuxtLink to="/enroll" class="bottom-tab">受付</NuxtLink>
      <button class="bottom-tab" @click="menuOpen = true">メニュー</button>
    </nav>

    <!-- 下部タブ分の余白（モバイルのみ・セーフエリア含む）。sm 以上は従来どおり。 -->
    <main class="p-4 pb-16 sm:pb-4">
      <slot />
    </main>
  </div>
</template>