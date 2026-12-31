/**
 * 共有トースト（2026-12-31・Nuxt UI パイロット移行）。
 *
 * 従来: 自作 DOM トースト（#toastWrap を document.body へ生成・viewport ピン留め・
 * stacking 上限・自動消去）だった。Nuxt UI 導入により、**描画・配置（portal）・
 * 自動消去・a11y を Nuxt UI の <Toaster />（app.vue に設置）へ委譲**する。
 *
 * 呼び出しシグネチャ `toast(msg, ok)` は据え置き（全ページの呼び出し側は無変更）。
 *   ok=true  → success（緑・4s 自動消去）
 *   ok=false → error（赤・7s 自動消去）
 *
 * 名前の衝突について: Nuxt UI 側にも `useToast` があるが、**ローカル composable
 * （app/composables/useToast.ts）が auto-import で優先される**ことを .nuxt/imports.d.ts
 * で確認済み（ページ側の `useToast()` は本ラッパー解決）。ファイル内では Nuxt UI の
 * useToast をエイリアスで明示 import し、再帰を避ける。
 */
import { useToast as useUiToast } from '@nuxt/ui/composables/useToast'

export function useToast() {
  const ui = useUiToast()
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