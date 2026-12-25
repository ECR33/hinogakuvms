// Supabase にログインした際のコールバック（hinogakuforms と同じ形）。
// Google 認証後に Supabase が ?code= 付きでここへ返す。
// コードをサーバ側でセッション cookie に交換し、ランディング（/）へリダイレクトする。
// → access_token などのトークンはブラウザの URL に渡らない（このサーバールートで受け取る）。
//
// 注意: redirect:false のため @nuxtjs/supabase はコールバックを自動生成しない。
// このルートが無いと、コールバック着信時に auth middleware が /login へ戻して
// セッショントークンを取りこぼし、ログインが成立しない。
import { serverSupabaseClient } from '#supabase/server'

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const code = query.code as string | undefined

  if (code) {
    const supabase = await serverSupabaseClient(event)
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) {
      return sendRedirect(event, '/')
    }
  }
  return sendRedirect(event, '/login?error=auth-failed')
})