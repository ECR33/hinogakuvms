<script setup lang="ts">
// ログイン画面。導線（パスキー＋Google）は AuthButtons に共通化（ログアウト後のランディング `/` と
// 同じ見た目にし、パスキー導線がどちらにも出るようにする）。
// Google OAuth のコールバックは /api/auth-callback（サーバ側）が受け、トークンはブラウザに渡さない。
//
// 2027-01-02 パスキー追加（docs/auth-login-design.md §パスキー）:
//  - パスキー = 日常の入口（この端末で一度登録していればメール入力なしで入れる）
//  - Google   = 身元の錨兼復旧経路（初回・新しい端末・パスキー削除時は必ずこちら）
//  - どちらも同じ Supabase セッション／JWT になるため、認可（membership 照合）は無変更。
const route = useRoute()
const failed = route.query.error === 'auth-failed'
</script>

<template>
  <!-- 2026-12-31: Nuxt UI ネイティブ化（UButton の loading・セマンティックカラー） -->
  <div class="mx-auto max-w-md pt-16">
    <h1 class="mb-3 text-xl font-semibold text-highlighted">ログイン</h1>
    <p class="mb-4 text-sm text-muted">テナント会員のアカウントでログインします。</p>
    <p v-if="failed" class="mb-3 text-sm text-error">認証に失敗しました。もう一度お試しください。</p>

    <AuthButtons />
  </div>
</template>
