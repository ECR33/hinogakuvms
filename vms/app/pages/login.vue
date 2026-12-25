<script setup lang="ts">
// Google OAuth 1回のみ。slack2mail と同一の Supabase プロジェクト・同一 Google OAuth client を使う。
// コールバックは /api/auth-callback（サーバ側）が受け、トークンはブラウザに渡さない。
const { busy, login } = useGoogleLogin()
const route = useRoute()
const failed = route.query.error === 'auth-failed'
</script>

<template>
  <div class="mx-auto max-w-md pt-16">
    <h1 class="mb-3 text-xl font-semibold">ログイン</h1>
    <p class="mb-4 text-sm text-gray-600">テナント会員（役員）の Google アカウントでログインします。</p>
    <p v-if="failed" class="mb-3 text-sm text-red-600">認証に失敗しました。もう一度お試しください。</p>
    <button class="btn-primary" :disabled="busy" @click="login">
      <span v-if="busy" class="spinner mr-1" aria-hidden="true" />{{ busy ? 'ログイン処理中…' : 'Google でログイン' }}
    </button>
  </div>
</template>