/**
 * ビューポートピン留め（2026-12-31・トースト／下部タブの画面外対策）。
 *
 * 症状: 一部のモバイルブラウザ（古い WebView・組込みブラウザ等）では
 * position:fixed がビューポートではなく document 基準で解決され、
 * 下端固定の要素（トースト・下部タブ）が縦に長いページ（チップ多数等）で
 * 画面外へ消失する。
 * 対策: 要素を JS でビューポート端にピン留めする（absolute + scroll/resize 時の
 * top 同期）。通常ブラウザでは fixed と視覚的に等価。CSS（fixed+bottom）は
 * フォールバックとして残る（JS 失敗時）。クライアント専用（SSR では no-op）。
 */
export function useViewportPin() {
  /**
   * モバイル用の下端オフセット（px）。
   * mobile（≤639px）では下部タブバーの分（clearance）＋セーフエリア、
   * desktop は 14px＋セーフエリア。セーフエリアは不可視要素で env() を計測。
   */
  function mobileBottomOffset(clearance: number): number {
    const mobile = window.matchMedia('(max-width: 639px)').matches
    let inset = 0
    try {
      const probe = document.createElement('div')
      probe.style.cssText =
        'position:absolute;visibility:hidden;height:0;padding-bottom:env(safe-area-inset-bottom,0px);'
      document.body.appendChild(probe)
      inset = parseFloat(getComputedStyle(probe).paddingBottom) || 0
      probe.remove()
    } catch {
      /* 計測不可でも 0 で続行 */
    }
    return (mobile ? clearance : 14) + inset
  }

  /**
   * 要素をビューポート下端にピン留め（offsetPx 分だけ上へずらす）。
   * scroll/resize で再同期（rAF 間引き）。position:fixed が document 基準でも
   * 画面下端を追従する。多重登録は呼び出し側で1回に抑えること。
   */
  function pinBottom(el: HTMLElement, offsetPx: number) {
    const apply = () => {
      const h = el.offsetHeight
      el.style.position = 'absolute'
      el.style.top = `${window.scrollY + window.innerHeight - h - offsetPx}px`
      el.style.bottom = 'auto'
    }
    apply()
    const handler = () => requestAnimationFrame(apply)
    window.addEventListener('scroll', handler, { passive: true })
    window.addEventListener('resize', handler)
  }

  return { pinBottom, mobileBottomOffset }
}