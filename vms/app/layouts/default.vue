<script setup lang="ts">
// 共通レイアウト: 見出し＋（ログイン中なら）ナビ・メール＋ログアウト。本文は <slot />。
// ログアウトは signOut 後に full reload（location.assign）して in-memory セッションも消す
// （旧 ##access_token 系の残留を防ぐ・hinogakuforms と同じ流儀）。
const user = useSupabaseUser()
const supabase = useSupabaseClient()

async function logout() {
  await supabase.auth.signOut()
  window.location.assign('/')
}
</script>

<template>
  <div class="min-h-screen bg-gray-50">
    <header class="border-b bg-white px-4 py-2">
      <!-- 縦持ちスマホでも崩れないよう nav・メール・ログアウトを全部 flex-wrap に。
           メールは長いと横にはみ出すため truncate（sm 以上では全文表示）。 -->
      <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <NuxtLink to="/" class="whitespace-nowrap text-sm font-semibold text-gray-800">Hinogaku VMS</NuxtLink>
        <div v-if="user" class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600">
          <nav class="flex flex-wrap items-center gap-x-3">
            <NuxtLink to="/" class="nav-link">ホーム</NuxtLink>
            <NuxtLink to="/catalog" class="nav-link">catalog</NuxtLink>
            <NuxtLink to="/mapper" class="nav-link">MAPPER</NuxtLink>
            <NuxtLink to="/enroll" class="nav-link">ENROLL</NuxtLink>
            <!-- 券面デザイナー: vms ネイティブページ（2026-12-28 UI 統一・旧 hub HTML の
                 同一オリジン配信＋nav ミラー注入は廃止）→ クライアントサイドナビで他の項目と揃える -->
            <NuxtLink to="/designer" class="nav-link">券面デザイナー</NuxtLink>
          </nav>
          <span class="max-w-[14rem] truncate sm:max-w-none">{{ user.email }}</span>
          <button class="btn whitespace-nowrap" @click="logout">ログアウト</button>
        </div>
      </div>
    </header>
    <main class="p-4">
      <slot />
    </main>
  </div>
</template>