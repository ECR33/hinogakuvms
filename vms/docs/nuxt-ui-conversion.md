# vms Nuxt UI ネイティブ化 変換規約（2026-12-31）

目標: 全ページ・レイアウトから独自UIクラス（.btn / .btn-primary / .card / .field-label /
.field-input / .nav-link / .drawer-link / .spinner）と生_gray系カラーを廃止し、
Nuxt UI コンポーネント＋セマンティックトークンだけで構成する。中継ぎコードは置かない。

## 1. コンポーネント写像

| 旧 | 新 |
|---|---|
| `<button class="btn">X</button>` | `<UButton variant="outline" color="neutral">X</UButton>`（旧 text-[11px] 相当は `size="xs"`） |
| `<button class="btn-primary">` | `<UButton>`（既定 solid・color=primary） |
| `<span class="spinner">`＋処理中ラベル | UButton の `:loading="busy"` prop（内蔵スピナー）。ラベルは `busy ? '…中' : '…'` の条件分岐は残してよい |
| `<a class="btn" :href target="_blank" rel="noopener">` | `<UButton :href="..." target="_blank" rel="noopener">`（Button は href/to 付きでリンク描画） |
| `<NuxtLink class="btn">` | `<UButton :to="...">` |
| `<div class="card">` | `<UCard>`（見出し・本文とも default slot 内） |
| `<label class="field-label">L</label><input class="field-input">` | `<UFormField label="L"><UInput v-model="..." /></UFormField>` |
| `<select class="field-input">`（option群） | `<UFormField label="L"><USelect v-model="..." :items="[{ label, value }]" /></UFormField>`。空値 option は label に説明を残す（例 `{ label: '（未設定 — RUNNER 既定）', value: '' }`） |
| チェックボックスの label 群（displayColumns 等） | `<UCheckboxGroup v-model="arr" :items="cols.map(c => ({ label: c, value: c }))" />`（items は labelKey=valueKey='label'/'value' 既定） |
| 緑/赤/灰の丸pill span（ステータス） | `<UBadge color="success \| error \| neutral" variant="subtle" size="xs">` |
| ⋯ メニュー（menuOpen で開閉するカード） | `<UDropdownMenu :items="[...]" :ui="{ content: 'w-52' }">` を UButton（`icon` 指定・variant="ghost"）を default slot に持つトリガーで。item は `{ label, icon?, disabled?, onSelect? }`。外部リンクは item に `href`（自動で ↗ アイコン） |
| ? ヘルプ（helpOpen で開閉するカード） | `UCollapsible`（`v-model="helpOpen"`・trigger slot に ? ボタン）でもよいが、現状の toggle＋`UCard` パネルでも可。**振る舞いは変えない**（既定閉・項目タップ/閉じるボタンで閉） |
| 削除確認の `window.confirm` | 今パスでは**据え置き**（別パスで UModal 化） |

## 2. カラー（セマンティックトークンへ）

- 本文・見出しの既定色: クラス付与なし（`html.dark` で自動反転）。`text-gray-900/800` は消すか `text-highlighted`
- 説明・補足（旧 text-gray-500/600）: `text-muted`（一段弱い旧 text-gray-400 は `text-toned`）
- エラー（旧 text-red-*）: `text-error`
- 警告バナー（旧 bg-amber-*）: `UAlert color="warning" variant="subtle"`、行内注意は `text-warning`
- 枠線（旧 border-gray-200/300）: `border-default`（`border border-default` 等）
- 面（旧 bg-white / bg-gray-50 ページ内面）: UCard 委任。手前の枠付きの小さな要素は `bg-elevated` or `bg-muted`
- **`dark:` バリアントの gray 類はすべて削除**（トークンで自動切替）
- ボタンの色: 主要操作=既定（primary solid）／補助=outline neutral／危険（削除）=`color="error" variant="outline"`（旧 btn＋赤ホバー）
- 外部リンクの ↗ 記号は UButton/UAlert 等の自動 externalIcon に任せる（手書き ↗ は削除可。DropdownMenu item の href は自動）

## 3. 不変条件

- `<script setup>` のデータロジック（$fetch・toast.add・state）は**変更しない**。Template 変換に徹する
  （USelect/CheckboxGroup の items 変換用の tiny computed は追加可）
- toast 呼び出し（useToast().add）は現状維持
- 機能・導線（? / ⋯ の内容・?event クエリ等）は維持。見た目の刷新のみ
- コメントは日本語で更新（置換の理由・日を一行）

## 4. 参照実装

`app/pages/index.vue` / `login.vue` / `unauthorized.vue`（2026-12-31 に本規約で変換済み）。
まずこれを読み、同じ流儀で他ページへ。