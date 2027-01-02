/**
 * パスキー（WebAuthn）— 会員ログインの短縮経路。
 *
 * 役割分担（docs/auth-login-design.md §パスキー）:
 *  - Google OAuth = 身元の錨（初回・復旧経路）。パスキー登録にはログイン済みであることが必須。
 *  - パスキー       = 日常の入口（discoverable credential なのでメール入力は不要）。
 *  - 認可は不変（tenant_users membership）。発行される JWT はどちらの経路でも同一。
 *
 * サーバ側（/api/*）はセッション cookie を見るだけなので、この composable の追加で
 * 認可コード（server/utils/auth.ts）や hub 側（checkOfficer / checkScanner）は変更しない。
 */

/** このブラウザで WebAuthn を試せるか（対応判定は supabase-js の内部実装に依らず自前で行う） */
export function isWebAuthnAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    !!window.navigator?.credentials
  )
}

/** supabase-js / ブラウザの例外を、画面に出せる日本語メッセージへ変換する */
export function passkeyErrorMessage(err: unknown): string {
  const code = (err as { code?: string; error_code?: string })?.code
    ?? (err as { error_code?: string })?.error_code
  switch (code) {
    case 'passkey_disabled':
      return 'このプロジェクトではパスキーが有効になっていません（Supabase: Authentication → Passkeys）'
    case 'too_many_passkeys':
      return 'パスキー登録数が上限です。既存のパスキーを削除してから再試行してください'
    case 'webauthn_credential_exists':
      return 'この端末のパスキーは既に登録済みです'
    case 'webauthn_credential_not_found':
      return 'この端末にパスキーは登録されていません。Google でログインしてから登録してください'
    case 'webauthn_challenge_expired':
    case 'webauthn_challenge_not_found':
      return '認証がタイムアウトしました。もう一度お試しください'
    case 'email_not_confirmed':
      return 'メールアドレスが未確認のためパスキーを使えません'
    case 'user_banned':
      return 'このアカウントは利用できません'
  }
  // navigator.credentials 側（ユーザー取消・時間切れ・非対応）は DOMException で届く
  const name = (err as { name?: string })?.name
  if (name === 'NotAllowedError') return '認証がキャンセルされたか、この端末では許可されていません'
  if (name === 'NotSupportedError' || name === 'SecurityError') return 'このブラウザ／端末ではパスキーを使えません'
  return (err as { message?: string })?.message ?? 'パスキー認証に失敗しました'
}

/**
 * 「この端末でパスキー登録済み」の記録。
 *
 * 注意点: WebAuthn には「この端末に credential が存在するか」を問い合わせる API が無い
 * （navigator.credentials に登録済みの鍵を一覧させる手段は仕様上存在しない）。
 * auth.passkey.list() はアカウント全体の登録一覧であり、端末別の情報が取れない。
 * → そのため「この端末で登録／ログインに成功した」事実を端末側の localStorage に残す。
 *   消去されても再登録するだけで、サーバは二重登録を webauthn_credential_exists で弾くため安全。
 */
const DEVICE_MARK_PREFIX = 'vms:passkey-device:'

function markKey(sub: string): string {
  return `${DEVICE_MARK_PREFIX}${sub}`
}

export function isDeviceRegistered(sub?: string | null): boolean {
  if (!sub || typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(markKey(sub)) === '1'
  } catch {
    return false
  }
}

function markDeviceRegistered(sub?: string | null): void {
  if (!sub || typeof window === 'undefined') return
  try {
    window.localStorage.setItem(markKey(sub), '1')
  } catch {
    // localStorage が使えない環境（プライベートモード等）では単に表示上常に登録導線が出るだけ
  }
}

export function usePasskey() {
  const supabase = useSupabaseClient()
  const user = useSupabaseUser()
  const busy = ref(false)
  // 対応判定は window を見るため SSR では true にできない。マウント後に立てて
  // SSR とクライアントの描画差分（hydration mismatch）を防ぐ。
  const supported = ref(false)
  // この端末で既に登録済みか（メニューの出し分け用）
  const deviceRegistered = ref(false)
  // 識別子は JWT ペイロードの sub（= Supabase ユーザーID）。
  // 注意: useSupabaseUser() の戻り値は User オブジェクトではなく **JwtPayload**（@nuxtjs/supabase の型）。
  // `id` を見てしまうと常に undefined で、端末マークが一度も書けなかった（2027-01-02 の不具合）。
  const currentSub = computed(
    () =>
      (user.value as { sub?: string; id?: string } | null)?.sub ??
      (user.value as { sub?: string; id?: string } | null)?.id ??
      null,
  )

  onMounted(() => {
    supported.value = isWebAuthnAvailable()
    deviceRegistered.value = isDeviceRegistered(currentSub.value)
  })
  // ログイン（セッション復元）で sub が後から確定した場合にも追従する
  watch(currentSub, (sub) => {
    deviceRegistered.value = isDeviceRegistered(sub)
  })

  /** ログイン済みの会員に、この端末のパスキーを追加登録させる（未ログインだとサーバが弾く） */
  async function register(): Promise<{ ok: boolean; message?: string }> {
    if (busy.value) return { ok: false, message: '処理中です' }
    if (!supported.value) return { ok: false, message: 'このブラウザではパスキーを使えません' }
    busy.value = true
    try {
      const { error } = await supabase.auth.registerPasskey()
      if (error) return { ok: false, message: passkeyErrorMessage(error) }
      markDeviceRegistered(currentSub.value)
      deviceRegistered.value = true
      return { ok: true }
    } catch (err) {
      return { ok: false, message: passkeyErrorMessage(err) }
    } finally {
      busy.value = false
    }
  }

  /** パスキーでセッションを樹立する。成功後は onAuthStateChange がユーザー状態を更新する */
  async function login(): Promise<{ ok: boolean; message?: string }> {
    if (busy.value) return { ok: false, message: '処理中です' }
    if (!supported.value) return { ok: false, message: 'このブラウザではパスキーを使えません' }
    busy.value = true
    try {
      const { error } = await supabase.auth.signInWithPasskey()
      if (error) return { ok: false, message: passkeyErrorMessage(error) }
      // ログイン成功 = この端末に credential がある証拠。以後この端末では登録メニューを出さない
      const { data } = await supabase.auth.getSession()
      markDeviceRegistered(currentSub.value ?? data.session?.user?.id ?? null)
      deviceRegistered.value = true
      return { ok: true }
    } catch (err) {
      return { ok: false, message: passkeyErrorMessage(err) }
    } finally {
      busy.value = false
    }
  }

  return { busy, supported, registered: deviceRegistered, register, login }
}
