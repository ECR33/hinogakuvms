/**
 * 共有トースト（2026-12-31・Nuxt UI パイロット移行・名前衝突回避）。
 *
 * 背景: Nuxt UI にも `useToast` composable があり、以前はローカルを同名 `useToast`
 * としていたため auto-import が衝突し、ページ側が Nuxt UI 側（`{ toast }`
 * プロパティを持たない）に解決されて `toast is not a function`（TypeError）になっていた。
 * → ラッパー名を `useStatusToast` にリネームして衝突を解消。内部の Nuxt UI `useToast`
 *   は auto-import（#imports 経由）で参照するため、直接サブパス import（事前バンドルで
 *   #imports が解決されず useState が undefined になる問題）を避けている。
 *
 * 呼び出しシグネチャ `toast(msg, ok)` は据え置き（コールサイトは composable 名のみ変更）。
 *   ok=true  → success（緑・4s 自動消去）
 *   ok=false → error（赤・7s 自動消去）
 * 描画は app.vue の <Toaster />（portal・bottom-right・max 3）が useState('toasts') を読む。
 */
export function useStatusToast() {
  const ui = useToast() // Nuxt UI の useToast（auto-import・#imports で useState 解決）
  function toast(msg: string, ok: boolean) {
    if (import.meta.server) return
    ui.add({
      title: msg,
      color: ok ? 'success' : 'error',
      duration: ok ? 4000 : 7000, // 従来と同じ自動消去（success 4s / error 7s）
    })
  }
  return { toast }
}