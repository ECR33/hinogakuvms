// 認証グローバル middleware（slack2mail / hinogakuforms と同じ根: tenant_users の RLS）。
// VMS は tenant = hinogaku 固定。公開: /（ランディング）・/login・/unauthorized。
// それ以外のページ（/mapper・/enroll・/catalog 等）はログイン＋hinogaku 会員であることが必須。
// useSupabaseUser / useSupabaseClient / navigateTo / useState は Nuxt の auto-import に任せる。
const VMS_TENANT_SLUG = 'hinogaku'

export default defineNuxtRouteMiddleware(async (to) => {
  const publicPaths = ['/', '/login', '/unauthorized']
  if (publicPaths.includes(to.path)) return

  const user = useSupabaseUser()
  if (!user.value) return navigateTo('/login')

  // hinogaku tenant の会員であることを確認（RLS: 本人の所属行のみ読める）
  const supabase = useSupabaseClient()
  const { data, error } = await supabase
    .from('tenant_users')
    .select('tenant_id, tenants!inner(slug, name)')
    .eq('tenants.slug', VMS_TENANT_SLUG)
    .maybeSingle()

  if (error || !data) return navigateTo('/unauthorized')
  // 会員ならこのまま該当ページへ（tenant 状態の保持は不要＝単一固定 tenant のため）
})