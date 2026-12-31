// hinogaku-vms-web: Nuxt 4 + Nitro(cloudflare-module preset)。hinogakuforms と同じ wrangler 構成。
// 認証は @nuxtjs/supabase に委譲（slack2mail と同一プロジェクト・同一 Google OAuth client）。
// 心臓部（checkin 冪等・印刷キュー）は別 Worker（hub/）が担当し、このアプリは UI・認証・
// 役員認証後の Worker へのプロキシを担う（Durable Objects はここでは持たない）。
import { defineNuxtConfig } from 'nuxt/config'
import tailwindcss from '@tailwindcss/postcss'

export default defineNuxtConfig({
  compatibilityDate: '2025-09-14',
  devtools: { enabled: false },

  // Nuxt 4 は外部 postcss.config.js をサポートしないため vite 側に直接置く
  vite: {
    css: {
      postcss: { plugins: [tailwindcss] },
    },
  },

  nitro: {
    preset: 'cloudflare-module',
  },

  // Nuxt UI（2026-12-31 パイロット導入）: overlay/toast 等の配置・a11y・セーフエリアを
  // ライブラリに委譲する狙い。まずは toast から段階導入し、問題なければ全体へ広げる。
  modules: ['@nuxtjs/supabase', '@nuxt/ui'],
  supabase: {
    redirect: false, // 認証制御は app/middleware/auth.global.ts
    types: false,
    redirectOptions: {
      login: '/login',
      callback: '/api/auth-callback',
      exclude: ['/'], // ランディング（/）は公開
    },
  },

  css: ['~/assets/css/main.css'],

  // supabase は公開値（publishable key + プロジェクト URL）。
  // ビルド時に焼き込み、未設定時の警告とクライアント側 URL 欠落を防ぐ
  // （hinogakuforms は .env / wrangler vars で同じことをしている）。
  runtimeConfig: {
    public: {
      supabase: {
        url: process.env.NUXT_PUBLIC_SUPABASE_URL ?? 'https://ekthiamerkjgnqxdzlih.supabase.co',
        key: process.env.NUXT_PUBLIC_SUPABASE_KEY ?? 'sb_publishable_ygAHS-nun5vo3AuQQEXMrA_QT86f0jK',
      },
    },
  },
})