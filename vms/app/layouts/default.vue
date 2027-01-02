<script setup lang="ts">
// 共通レイアウト（Nuxt UI ネイティブ再構築・2026-12-31）:
//  - ヘッダー／ナビ／モバイルドロワー／下部タブを Nuxt UI コンポーネント＋ダーク対応で構築。
//  - モバイルメニューは Nuxt UI の UDrawer（2027-01-01: トリガーは下部タブの「メニュー」のみ。
//    ヘッダー側の重複ボタンは廃止）。open は v-model で管理し、リンククリックで閉じる。
//  - 下部タブは position:fixed のまま（Nuxt UI に該当コンポーネントなし）。fixed が document
//    基準で解決される環境での画面外消失対策は useViewportPin をタブバーのみ継続使用。
//  - ログアウトは signOut 後に full reload（location.assign）して in-memory セッションも消す。
const user = useSupabaseUser()
const supabase = useSupabaseClient()
const menuOpen = ref(false)
const toast = useToast()

// 2027-01-02: パスキー登録導線（ログイン済み会員のこの端末への credential 追加）。
// 登録にはログイン済みであることが必須＝ここからしか押せない位置に置く。
// pkRegistered: この端末で登録／パスキーログインに成功済みならメニューを出さない
// （WebAuthn には端末上の credential を列挙する API が無いため、端末側の記録で判定している）。
const { busy: pkBusy, supported: pkSupported, registered: pkRegistered, register: pkRegister } = usePasskey()

async function registerPasskey() {
  const result = await pkRegister()
  if (result.ok) {
    toast.add({ title: 'この端末にパスキーを登録しました', color: 'success' })
  } else {
    toast.add({ title: result.message ?? 'パスキー登録に失敗しました', color: 'error' })
  }
}

// 2027-01-01: メールアドレス＋ログアウトをアカウントドロップダウンへ統合（ヘッダーの混雑解消）。
const accountItems = computed(() => [
  [{ label: user.value?.email ?? '', disabled: true, color: 'neutral' as const }],
  // 2027-01-02: パスキー登録（WebAuthn 対応端末のみ表示）。
  // この端末での登録／パスキーログインが済んでいる場合は項目そのものを出さない。
  ...(pkSupported.value && !pkRegistered.value
    ? [[{ label: pkBusy.value ? 'パスキー登録中…' : 'この端末をパスキー登録', onSelect: () => registerPasskey() }]]
    : []),
  // 2027-01-01: ホームの「（再ログイン）」リンクはヘッダーへ集約（メール表示と同居）。
  [{ label: '再ログイン', to: '/login' }],
  [{ label: 'ログアウト', onSelect: () => logout() }],
])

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
  <!-- 2026-12-31: Nuxt UI ネイティブ化の完結。ナビ/ドロワーリンクも UButton(:to) 化し、
       独自 .nav-link/.nav-group-label/.drawer-link クラスへの依存を廃止（セマンティックカラーへ）。
       下部タブは Nuxt UI に該当コンポーネント无いためカスタム維持（トークン化は main.css 側）。 -->
  <div class="min-h-screen bg-default">
    <header class="border-b border-default bg-elevated px-4 py-2">
      <div class="flex items-center justify-between gap-x-3">
        <NuxtLink to="/" class="whitespace-nowrap text-sm font-semibold text-highlighted">
          Hinogaku VMS
        </NuxtLink>

        <!-- 2027-01-01: ページタイトル／アクション領域。各ページの h1 と ⋯／? を
             Teleport でここへ寄せる（タイトル行の縦スペース節約）。
             PC は タイトルは左（ブランド直後）、ナビ（画面遷移）→ ページ操作（⋯／?）→
             アカウント を右端にまとめる（mr-auto でタイトルを左寄せ）。
             空の容器は幅 0 でレイアウトに影響なし。 -->
        <div class="flex min-w-0 flex-1 items-center gap-x-3 justify-end">
          <div id="page-title" class="mr-auto flex min-w-0 items-center"></div>
          <!-- デスクトップ（sm 以上）: 横並びナビ。グループ分けは文字ラベルではなく
               「|」区切りで軽く表現（準備＝作成・割当・デザイン ／ 当日＝受付）。 -->
          <nav v-if="user" class="hidden items-center gap-x-2 sm:flex">
            <UButton to="/" variant="ghost" color="neutral" size="sm">ホーム</UButton>
            <span class="text-toned" aria-hidden="true">|</span>
            <UButton to="/catalog" variant="ghost" color="neutral" size="sm">catalog</UButton>
            <UButton to="/mapper" variant="ghost" color="neutral" size="sm">MAPPER</UButton>
            <UButton to="/designer" variant="ghost" color="neutral" size="sm">券面デザイナー</UButton>
            <span class="text-toned" aria-hidden="true">|</span>
            <UButton to="/enroll" variant="ghost" color="neutral" size="sm">受付</UButton>
          </nav>
          <div id="page-actions" class="flex shrink-0 items-center gap-1"></div>
          <!-- 2027-01-01: メール＋ログアウトをアカウントドロップダウンへ統合 -->
          <UDropdownMenu v-if="user" :items="accountItems">
            <UButton
              variant="ghost"
              color="neutral"
              size="xs"
              icon="i-lucide-circle-user-round"
              aria-label="アカウント"
            />
          </UDropdownMenu>
        </div>

        <!-- モバイルのドロワー（2027-01-01: ヘッダーの「メニュー」ボタンを廃止）。
             下部タブの「メニュー」と同一ドロワーへの重複導線は UI 上不要との判断で、
             ヘッダーはブランドリンクのみ。UDrawer は default slot（トリガー）が無い形で
             v-model:open のみ制御（DrawerTrigger は slots.default がある時だけ描画される）。
             開く導線は下部タブのみ（bottom-tabbar はモバイルのみ表示）。 -->
        <UDrawer v-if="user" v-model:open="menuOpen">
          <template #content>
            <p class="mb-3 truncate text-xs text-muted">{{ user?.email }}</p>
            <!-- リンククリックでドロワーを閉じる（バブルアップで一括） -->
            <div class="flex flex-col gap-1" @click="menuOpen = false">
              <UButton to="/" variant="ghost" color="neutral" size="sm" class="justify-start">ホーム</UButton>
              <span class="mt-1 text-[10px] font-medium text-toned">準備</span>
              <UButton to="/catalog" variant="ghost" color="neutral" size="sm" class="justify-start">catalog</UButton>
              <UButton to="/mapper" variant="ghost" color="neutral" size="sm" class="justify-start">MAPPER</UButton>
              <UButton to="/designer" variant="ghost" color="neutral" size="sm" class="justify-start">券面デザイナー</UButton>
              <span class="mt-1 text-[10px] font-medium text-toned">当日</span>
              <UButton to="/enroll" variant="ghost" color="neutral" size="sm" class="justify-start">受付</UButton>
            </div>
            <!-- 2027-01-02: パスキー登録（モバイルが主戦場なのでドロワーにも置く・対応端末のみ）。
                 この端末で登録済みならボタンを出さず、登録済みであることだけ示す。 -->
            <UButton
              v-if="pkSupported && !pkRegistered"
              class="mt-4 w-full"
              variant="outline"
              color="neutral"
              :loading="pkBusy"
              @click="registerPasskey"
            >
              この端末をパスキー登録
            </UButton>
            <p v-else-if="pkSupported && pkRegistered" class="mt-4 text-[10px] text-toned">
              この端末はパスキー登録済みです（次回からパスキーでログインできます）。
            </p>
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