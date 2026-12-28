<script setup lang="ts">
// ランディング（公開）。ログイン済みなら「準備／当日」の2セクション、未ログインならログインボタン。
// 会員判定（hinogaku tenant）は middleware が各操作ページで担保する（ここではない）。
// 2026-12-28 メニュー整理: イベント前の準備と当日オペレーションを分離してわかりやすく。
const user = useSupabaseUser()
const { busy, login } = useGoogleLogin()

const email = computed(() => user.value?.email ?? '')
const loggedIn = computed(() => !!user.value)
</script>

<template>
  <div class="mx-auto max-w-2xl pt-10">
    <h1 class="mb-1 text-xl font-semibold">Hinogaku VMS — 受付管理（役員）</h1>
    <p class="mb-6 text-sm text-gray-600">
      slack2mail と同じ認証基盤（Google アカウント）でログインします。データは hinogaku テナント固定です。
    </p>

    <div v-if="!loggedIn" class="card">
      <p class="mb-3 text-sm text-gray-700">役員としてログインしてください</p>
      <button class="btn-primary" :disabled="busy" @click="login">
        <span v-if="busy" class="spinner mr-1" aria-hidden="true" />{{ busy ? 'ログイン処理中…' : 'Google でログイン' }}
      </button>
    </div>

    <div v-else>
      <p class="mb-4 text-sm text-gray-700">
        ログイン中: <span class="font-semibold">{{ email }}</span>
        <NuxtLink to="/login" class="ml-2 text-xs text-gray-500 underline">（再ログイン）</NuxtLink>
      </p>

      <!-- イベントの準備（イベント前）: イベント作成・列割当・券面デザイン -->
      <div class="card mb-4">
        <h2 class="mb-1 text-sm font-semibold text-gray-800">イベントの準備</h2>
        <p class="mb-3 text-xs text-gray-500">イベント前に行う設定。イベントの作成・名簿の列割当・券面デザイン。</p>
        <div class="flex flex-col gap-2">
          <NuxtLink to="/catalog" class="btn text-left">catalog メンテ（イベント追加・クローズ）</NuxtLink>
          <NuxtLink to="/mapper" class="btn text-left">MAPPER（列割当）</NuxtLink>
          <NuxtLink to="/designer" class="btn text-left">券面デザイナー（券面デザイン・イベント毎に選択）</NuxtLink>
        </div>
      </div>

      <!-- 当日のオペレーション: 当日登録と受付進行 -->
      <div class="card">
        <h2 class="mb-1 text-sm font-semibold text-gray-800">当日のオペレーション</h2>
        <p class="mb-3 text-xs text-gray-500">
          当日に行う操作。スキャン受付は hinotike（外部）・印刷は RUNNER（受付PC）が担当します。
        </p>
        <div class="flex flex-col gap-2">
          <NuxtLink to="/enroll" class="btn text-left">ENROLL（当日登録）</NuxtLink>
        </div>
      </div>
    </div>
  </div>
</template>