/**
 * Google ログイン（Supabase OAuth の開始）。hinogakuforms と同じ。
 * redirectTo は /api/auth-callback（サーバ側で code→セッション cookie 化）。
 * → トークンの情報はブラウザの URL に渡らない（サーバで受け、cookie 保持後に画面へ戻す）。
 */
export function useGoogleLogin() {
  const supabase = useSupabaseClient()
  const busy = ref(false)

  async function login() {
    if (busy.value) return
    busy.value = true
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/api/auth-callback` },
    })
    // 画面遷移は signInWithOAuth 側が行う。失敗時だけ busy を戻して再試行可能にする
    if (error) {
      busy.value = false
      console.error('login error', error)
    }
  }

  return { busy, login }
}