<script setup lang="ts">
/**
 * ログイン導線の共通部品（パスキー＋Google）。
 * ランディング `/`（index.vue）と `/login` の両方から使う。
 * → 以前は index.vue 側に Google ボタンが独自実装されており、ログアウト後の
 *   ランディングでパスキー導線が出なかった（2027-01-02 の不具合）。ここで一元化する。
 */
const props = withDefaults(defineProps<{
  /** 主ボタンをパスキーにするか（未ログインの通常導線では true） */
  primaryPasskey?: boolean
  /** 説明文を出すか */
  hint?: boolean
}>(), { primaryPasskey: true, hint: true })

const { busy, login } = useGoogleLogin()
const { busy: pkBusy, supported, login: pkLogin } = usePasskey()
const message = ref('')

async function signInWithPasskey() {
  message.value = ''
  const result = await pkLogin()
  if (result.ok) {
    // Google 経路（/api/auth-callback）と同じくランディングへ。membership は middleware が確認する
    await navigateTo('/')
  } else {
    message.value = result.message ?? 'パスキー認証に失敗しました'
  }
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <!-- パスキーはクライアントでのみ対応判定するため、描画はマウント後（SSR と混ぜない） -->
    <div v-if="supported" class="flex flex-col gap-2">
      <UButton
        :color="primaryPasskey ? 'primary' : 'neutral'"
        :variant="primaryPasskey ? 'solid' : 'outline'"
        :loading="pkBusy"
        @click="signInWithPasskey"
      >
        {{ pkBusy ? 'パスキー確認中…' : 'パスキーでログイン' }}
      </UButton>
      <p v-if="hint" class="text-xs text-muted">この端末にパスキーを登録済みの場合に使えます。</p>
    </div>

    <UButton
      :color="supported && primaryPasskey ? 'neutral' : 'primary'"
      :variant="supported && primaryPasskey ? 'outline' : 'solid'"
      :loading="busy"
      @click="login"
    >
      {{ busy ? 'ログイン処理中…' : 'Google でログイン' }}
    </UButton>

    <p v-if="hint" class="text-xs text-muted">
      初回・新しい端末・パスキーを削除した場合はここでログインし、
      アカウントメニューの「この端末をパスキー登録」から登録してください。
    </p>

    <p v-if="message" class="text-sm text-error">{{ message }}</p>
  </div>
</template>
