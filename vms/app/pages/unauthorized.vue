<template>
  <!-- 2026-12-31: Nuxt UI ネイティブ化（UButton(:to)・セマンティックカラー） -->
  <div class="mx-auto max-w-md pt-16">
    <h1 class="mb-3 text-xl font-semibold text-highlighted">アクセス権限がありません</h1>
    <p class="mb-4 text-sm text-muted">
      このアカウントは hinogaku テナントの会員ではありません。役員へ相談して tenant_users に登録してください。
    </p>
    <UButton to="/" variant="outline" color="neutral">ランディングへ戻る</UButton>
  </div>
</template>