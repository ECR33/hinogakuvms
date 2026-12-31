<script setup lang="ts">
// 共通レイアウト（2026-12-30 モバイル対応刷新）:
//  - デスクトップ（sm 以上）: 見出し＋横並びナビ・メール＋ログアウト（従来と同一）
//  - モバイル（sm 未満・ログイン中）: 見出し＋☰ ボタンのみ。☰ でドロワーメニュー
//    （準備／当日グループ・メール・ログアウトを集約）。画面下に固定タブ（受付／メニュー）。
//    → 当日の「受付」への即時アクセス（タブ）と、準備系への到達可能性（ドロワー）の両立。
// ログアウトは signOut 後に full reload（location.assign）して in-memory セッションも消す
// （旧 ##access_token 系の残留を防ぐ・hinogakuforms と同じ流儀）。
const user = useSupabaseUser()
const supabase = useSupabaseClient()
const menuOpen = ref(false)

async function logout() {
  await supabase.auth.signOut()
  window.location.assign('/')
}

// 下部タブのビューポートピン留め（2026-12-31）: position:fixed が document 基準で
// 解決されるブラウザ（古いWebView・組込みブラウザ等）では、縦に長いページで
// タブバーが画面外へ消失する症状があったため、JS で画面下端に固定し直す
// （useViewportPin。offset 0＝タブは画面最下端・セーフエリアは CSS padding が担当）。
const { pinBottom } = useViewportPin()
// タブバーは v-if="user"（セッション解決は非同期）のため、user 確定後に
// DOM 反映（nextTick）を待ってからピン留めする。initial は immediate で担保。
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
  <div class="min-h-screen bg-gray-50">
    <header class="border-b bg-white px-4 py-2">
      <div class="flex items-center justify-between gap-x-3">
        <NuxtLink to="/" class="whitespace-nowrap text-sm font-semibold text-gray-800">Hinogaku VMS</NuxtLink>
        <!-- デスクトップのみ: 横並びナビ（従来そのまま） -->
        <div v-if="user" class="hidden items-center gap-x-3 text-xs text-gray-600 sm:flex">
          <nav class="flex items-center gap-x-2">
            <NuxtLink to="/" class="nav-link">ホーム</NuxtLink>
            <!-- 「準備／当日」でグループ化（2026-12-28 メニュー整理）:
                 準備＝イベント作成・列割当・券面デザイン ／ 当日＝受付（探して印刷・新規登録） -->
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
          <span class="max-w-[14rem] truncate">{{ user.email }}</span>
          <button class="btn whitespace-nowrap" @click="logout">ログアウト</button>
        </div>
        <!-- モバイルのみ: ☰（ドロワーを開く） -->
        <button v-if="user" class="btn whitespace-nowrap sm:hidden" @click="menuOpen = true">
          ☰ メニュー
        </button>
      </div>
    </header>

    <!-- ドロワーメニュー（モバイルのみ・menuOpen 時）:
         背景クリックまたは各リンクで閉じる。リンクはコンテナ側の click で一括クローズ。 -->
    <div v-if="menuOpen && user" class="drawer-backdrop" @click="menuOpen = false">
      <aside class="drawer-panel" @click.stop>
        <div class="mb-3 flex items-center justify-between">
          <span class="text-sm font-semibold text-gray-800">メニュー</span>
          <button class="btn whitespace-nowrap" @click="menuOpen = false">閉じる</button>
        </div>
        <p class="mb-3 truncate text-xs text-gray-500">{{ user.email }}</p>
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
        <button class="btn mt-4 w-full" @click="logout">ログアウト</button>
      </aside>
    </div>

    <!-- モバイル下部固定タブ（ログイン中のみ）: 受付（当日の即時アクセス）／メニュー（☰ と同じドロワー） -->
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