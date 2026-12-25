<script setup lang="ts">
// 共通レイアウト: 見出し＋（ログイン中なら）メール＋ログアウト。本文は <slot />。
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
    <header class="flex flex-wrap items-center justify-between gap-2 border-b bg-white px-4 py-2">
      <NuxtLink to="/" class="text-sm font-semibold text-gray-800">Hinogaku VMS</NuxtLink>
      <div v-if="user" class="flex items-center gap-3 text-xs text-gray-600">
        <nav class="flex items-center gap-3">
          <NuxtLink to="/" class="nav-link">ホーム</NuxtLink>
          <NuxtLink to="/catalog" class="nav-link">catalog</NuxtLink>
          <NuxtLink to="/mapper" class="nav-link">MAPPER</NuxtLink>
          <NuxtLink to="/enroll" class="nav-link">ENROLL</NuxtLink>
        </nav>
        <span>{{ user.email }}</span>
        <button class="btn" @click="logout">ログアウト</button>
      </div>
    </header>
    <main class="p-4">
      <slot />
    </main>
  </div>
</template>