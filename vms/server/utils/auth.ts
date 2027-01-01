// サーバ側 API の会員ガード（API ルートは page middleware を通らないためここで自前チェックする）。
// RLS はユーザー JWT に依存するため、セッション cookie からクライアントを作る
// （cookie の復号は @supabase/ssr に一任＝hinogakuforms server/utils/auth.ts と同じ流儀）。
import type { H3Event } from 'h3'
import { serverSupabaseClient, serverSupabaseUser } from '#supabase/server'

const VMS_TENANT_SLUG = 'hinogaku'

/** ログイン＋テナント会員（tenant_users）を検証し、会員メールを返す（未ログイン 401 / 非会員 403） */
export async function requireMember(event: H3Event): Promise<string> {
  const user = await serverSupabaseUser(event).catch(() => null)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'ログインが必要です' })

  const client = await serverSupabaseClient(event)
  const { data, error } = await client
    .from('tenant_users')
    .select('tenant_id, tenants!inner(slug)')
    .eq('tenants.slug', VMS_TENANT_SLUG)
    .maybeSingle()

  if (error || !data) throw createError({ statusCode: 403, statusMessage: 'hinogaku テナントの会員ではありません' })
  return user.email ?? ''
}