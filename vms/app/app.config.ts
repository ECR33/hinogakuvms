// Nuxt UI のカラーテーマ（2026-12-31 追加）。
// 既定（primary=green 等）はアプリの既往の見た目（indigo 基調）と合わないため、
// 主要色を indigo へ寄せる。セマンティック色（success/warning/error）は
// 意味そのものの色なので既定のまま。変更ここ（alias → Tailwind パレット名）。
export default defineAppConfig({
  ui: {
    colors: {
      primary: 'indigo',
    },
  },
})