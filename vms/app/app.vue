<script setup lang="ts">
// PWA セーフエリア対応（2026-12-30 モバイルUI刷新とセット）:
// env(safe-area-inset-*) が機能するには viewport-fit=cover が必要。
// Nuxt の既定 viewport に merge する（既存の width/initial-scale は維持）。
useHead({
  meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' }],
})
</script>

<template>
  <NuxtLayout>
    <NuxtPage />
    <!-- Nuxt UI トースト本体（2026-12-31 パイロット）。portal 既定・position 既定 bottom-right。
         max=3 は従来 useToast の上限（3件）に合わせ、画面覆いを防ぐ。
         2026-12-31 修正: v4 の自動登録名は UToaster（v3 の Toaster ではない）。
         「Toaster」では解決されず、トーストが一度も表示されなかった
         （dev サーバの Vue warn: Failed to resolve component: Toaster）。 -->
    <UToaster :max="3" />
  </NuxtLayout>
</template>