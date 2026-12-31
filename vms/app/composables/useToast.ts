/**
 * 共有トースト（2026-12-28 UI 統一・hub の toast と同じ視覚言語）。
 *
 * 状態メッセージはフロー外（画面右下固定）に stacking 表示し、自動消去する
 * （success 4s / error 7s）。旧実装のインライン .status/saveMsg 表示は
 * 「永続（消えない）」「表示のたびにレイアウトが押される」問題があったため置換。
 *
 * 使い方は hub と同一: toast(msg, ok) — ok=true で緑（success）・false で赤（error）。
 * コンテナは初回呼び出しで自動生成（HTML 改修不要）。SSR では no-op。
 */
import { useViewportPin } from './useViewportPin'

export function useToast() {
  function toast(msg: string, ok: boolean) {
    if (import.meta.server) return
    let wrap = document.getElementById('toastWrap')
    if (!wrap) {
      wrap = document.createElement('div')
      wrap.id = 'toastWrap'
      wrap.className = 'toastWrap'
      document.body.appendChild(wrap)
      // ビューポート下端へピン留め（2026-12-31）: position:fixed が document 基準で
      // 解決されるブラウザ（古いWebView・組込みブラウザ等）では、縦に長いページで
      // トーストが画面外へ消失する症状があったため、JS で画面下端に固定し直す
      // （useViewportPin）。offset は下部タブバー回避（mobile 60px）＋セーフエリア。
      try {
        const { pinBottom, mobileBottomOffset } = useViewportPin()
        pinBottom(wrap as HTMLElement, mobileBottomOffset(60))
      } catch {
        /* ピン留め失敗時は CSS（fixed+bottom）にフォールバック */
      }
    }
    // stacking 上限（2026-12-31）: 3 件を超えたら最古を即削除して画面覆いを防ぐ。
    // （CSS 側 .toastWrap の max-height:40vh と二重の安全策。長い一覧画面での重なり対策。）
    while (wrap.children.length >= 3) {
      wrap.removeChild(wrap.firstElementChild as Node)
    }
    const t = document.createElement('div')
    t.className = `toast ${ok ? 'ok' : 'err'}`
    t.textContent = msg
    wrap.appendChild(t)
    const life = ok ? 4000 : 7000
    setTimeout(() => {
      if (!t.parentNode) return
      t.style.transition = 'opacity 0.3s'
      t.style.opacity = '0'
      setTimeout(() => {
        if (t.parentNode) t.parentNode.removeChild(t)
      }, 320)
    }, life)
  }
  return { toast }
}