# RUNNER 印刷基盤 設計案（Windows/Linux 対応・券面デザイン機構）

- 作成: 2026-12-26（設計確定前の相談用ドラフト。実装未着手）
- 対象: `runner/`（RUNNER）＋ 最小限の HUB 変更＋ MAPPER

## 1. ねらい

受付会場の PRINT 経路（M5 残作業「印刷 end-to-end」）を、次の要件で確定する。

1. RUNNER は **Windows と Linux の両方**で動く（受付PCがどちらでもよい）
2. 券面の **デザインは複数持ち、イベントごとに選べる**
3. デザインの定義と管理場所を明確化する
4. RUNNER から印刷物まで（transport を含む）を両OSで同一設計で成立させる

## 2. 全体のレイヤ構成（設計の骨子）

券面印刷を3層に切り分ける。OS差が出るのは一番下の層だけでよい、というのが本設計の要点。

```
┌──────────────────────────────────────────────┐
│ ① fields＋デザイン組み立て（HUB）               │
│    checkin/enroll が mapping の printColumns   │
│    ＋窓口＋時刻から fields を作り、選択済み     │
│    デザイン（designId＋JSON）を job に同梱      │
├──────────────────────────────────────────────┤
│ ② レイアウト描画（RUNNER・追加）                │
│    job 内のデザイン＋fields を                  │
│    プリンタ命令列（ラベルデータ）に描画          │
├──────────────────────────────────────────────┤
│ ③ transport（RUNNER・OS差はここに閉じる）      │
│    tcp(9100)・プリンタ自動検出 / mock          │
└──────────────────────────────────────────────┘
```

- ① は既存経路＋デザイン同梱（デザインの保管とエディタは HUB 側・§4）
- ② は純JS・OS非依存。デザインが何であれ描画器は1本
- ③ のみ OS 差を閉じ込める。**「デザインを変えても transport は同じ、
  OS が違っても ①② は同じ」** を達成する

## 3. 印刷 transport: ネットプリント（TCP 9100）のみ

### 3.1 決定（2026-12-26 ユーザー確認）

- **transport はネットプリント（TCP 9100）一本。USB はやめる**（OS依存コードが
  増えるため。Win/Linux 共通コードを維持する方針）
- printer の**有線LAN or 無線LAN は printer 側設定**で環境に合わせて選ぶ
  （RUNNER のコードは接続方式に関係なく同じ。IP が見えれば良いため）

### 3.2 ネットワーク環境の現実と「サブネット変更」問題

- 会場・練習環境は「無線LANルータ／スマホのテザリング／家のWi-Fi」と
  さまざまで、**サブネットは変わる**。サブネットが変わるとルーティングされ
  なくなるため、**固定IP・DHCP予約は使えない**（ユーザー判断・2026-12-26）。
- → 対策は「IP を知らないまま printer を見つける」こと。**サブネット自動検出**を
  RUNNER に実装する（§3.3）。設定ファイルに IP を書かなくてよい。

### 3.3 サブネット自動検出（純JS・両OS共通）

起動時（＋印刷失敗時・再接続時）に:

1. `node:os` の `networkInterfaces()` で自分の IPv4 を得る → /24 サブネットを決定
   （テザリングでも家Wi-Fiでも同じ手順で出自のサブネットが出る）
2. そのサブネット全体（254ホスト）へ TCP 9100 を並列プロード
   （タイムアウト 300ms 程度・合計 1〜2 秒）
3. 応答した host を printer 候補として採用。複数見つかった場合は管理画面で
   確認・選択できる状態にする（選択結果は config に保存し次回から自動採用。
    設定 `PRINTER_HOST` 明示指定は上書き用）
4. 検出結果はキャッシュ。印刷失敗のたびに再検出すれば、ルータ持ち込み・
   サブネット変更・printer の再接続にすべて自動追従する

- 依存ゼロ・OS非依存（node:os と node:net のみ）。Wi-Fi/有線どちらの printer でも
  同じ（L2 の違いは TCP から見えない）

**「9100 に他機器が混ざったら」的一般対応（2026-12-26 調査）**:

- 9100 は raw printing の**慣例ポート**であり、識別の仕組みではない
  （[Xerox: Raw TCP/IP (Port 9100)](https://www.support.xerox.com/en-us/article/KB0031392) 等）。
  Brother QL のネットワーク設定ツールは **IP の変更はできるがポート変更の
  オプションはない**（[Brother: IP address 変更](https://help.brother-usa.com/app/answers/detail/a_id/169091/)）。
  → 「ポートをずらして区別する」方式は使えない
- 標準的な識別は **DNS-SD / mDNS（Bonjour）**。Brother の print server は
  mDNS 対応で、**Web Based Management で discovery 名（hostname）を変更できる**
  （[Brother: network discovery name](https://help.brother-usa.com/app/answers/detail/a_id/170058/)）。
  mDNS で `_printer._tcp` を引けば「printer と名乗る機器」として特定できる
  → 必要になったら**純JSの最小 mDNS クエリ（PTR 質問・UDP multicast・~100行）**
  を追加する道は開いている（依存ゼロ維持）
- 現実的な着地: 会場 LAN に printer 1台以外が 9100 を open にしていることは
  めったにないため、**プロード → 候補1件なら自動採用 → 複数件なら管理画面で
  選択・保存**という運用で十分。mDNS による自動名寄せは将来の拡張として予約
- 「他方を止める」は現実的でない（複合機等は他の用途がある）

### 3.4 設定

- `PRINTER_HOST`: 省略可（省略時=自動検出）。明示指定はデバッグ・固定環境用の上書き
- `PRINT_TRANSPORT=tcp|mock`: 実機なしで開発する場合の mock 切り替え用

## 4. 券面デザイン: 形式と管理場所

### 4.1 置き場所 — HUB 側・中央管理（2026-12-26 ユーザー決定）

- デザインは **HUB 側で中央管理**し、**MAPPER から作成・編集する**。
  RUNNER は「印刷時にプリンタと接続するために起動するワーカー」という位置づけ
  （ユーザーの操作感）。デザインを RUNNER 側に置くと印刷用 PC に固定され、
  **中央コントロールできない**ため保管・エディタとも HUB 側に置く。
- 保管先案: **config シートの "designs" タブ**（グローバルなデザインライブラリ。
  1 デザイン1行: id | name | JSON）。名簿側は選択（§4.3 の print_design）だけを持つ。
- 読み書きは HUB Worker 経由（mapping と同じ API 形）。デザイン読込は既存の
  isolate cache を流用し、**保存時に cache を無効化**（mapping cache と同様）。
- print_job は解決済みデザイン JSON を同梱（§4.3）→ **RUNNER にローカル
  designs は不要・取得ロジックも不要**（stateless。オンライン前提は M5 D4 と整合）

### 4.2 形式 — JSONレイアウト宣言（案）

Brother QL のラベルは用紙サイズ（62mm 等）・連続用紙・字体が限られるため、
自由度の高い HTML ではなく宣言形式が実用。例:

```json
{
  "name": "default",
  "label": { "continuous": true, "autoCut": true, "widthMm": 62 },
  "orientation": "portrait",
  "fontSizesMm": { "large": 9, "base": 6 },
  "rows": [
    { "field": "よみがな", "style": { "size": "large", "bold": true } },
    { "field": "カテゴリ" },
    { "prefix": "受付 ", "field": "受付番号" },
    { "field": "到着時刻", "format": "hh:mm" }
  ]
}
```

- `field`: 券面項目の供給源は **① MAPPER で割当たてる項目（printColumns・表示列）**
  と **② システムが必要とする項目** の2系統（2026-12-26 ユーザー確定）。
  ② の代表例は **窓口（誰が受付したか）** と **印刷時刻（いつ印刷したか）**。
  複数人が受付・印刷するため、自分の券面を判別しやすくする狙い。
  いずれの項目も **デザイン上の行の追加/削除で ON/OFF できる**（オプション）。
  HUB は fields に ①∪② の全キーを供給し、デザインが参照する行だけ出力する
- `prefix` / `text`: 固定文
- `style`: 描画器が解釈する語彙。**確定済み: 文字サイズ・ボールド・斜体・下線**
  （2026-12-26 ユーザー）。printer 組み込み font の指定に map する。詳細デザインは未詰め
- `orientation`: **印刷方向（2026-12-27 ユーザー依頼・portrait | landscape・省略時 portrait）**。
  portrait=縦（行を縦に積む・tape 幅 widthMm が券面の幅）。landscape=横長
  （内容が左→右に流れる・widthMm が券面の高さ）。プレビューは両方描画・保存も対応済み。
  **実プリンタへの写像（命令列の向き・カット位置）は P4（RUNNER 描画器）で確定**
- **サイズは mm で宣言する**（2026-12-26 ユーザー希望:「1枚あたり何mm使うか知りたい」）。
  描画器が行の高さ（字体高さ＋間隔）を合算し、**ラベル高さ(mm)を算出**して
  プレビューに表示する。幅はロールで固定（例: 62mm）。自動カット位置は
  合計高さ＋余りでデザインごとに固定。プリンタ命令の字体サイズは printer 単位の
  ため mm↔単位換算は描画時に行う（dpi は P4 で実機校正）
- 未知の field は空欄扱い（欠損で印刷全体を落さない）
- **用紙は連続用紙＋自動カット**（2026-12-26 ユーザー決定）。ラベル長さは
  デザインごとに固定を想定し、長い文字で長さが変わることは避ける
  （行固定・ellipsis 切り詰めなど、デザイン側で長さを凍結する）

### 4.3 イベントごとの選択と配送

- 名簿「設定」タブの既存 `key|value` に **`print_design=default`** を1行追加
  （MAPPER の割当画面に「デザイン」ドロップダウンを1つ足すだけ）
- HUB の checkin/enroll は designId を解決し、designs タブからデザイン JSON を
  読んで（cache 経由）**print_job に `design` オブジェクトとして同梱**。
  RUNNER はそのまま描画する。
- HUB 側の差分: mapping 1フィールド＋designs タブ読込（cache）＋job 生成数行。
  デザイン解決は **HUB 側**で行う（2026-12-26 変更: RUNNER は stateless な
  印刷ワーカーという決定に伴い、従来案の「RUNNER がローカルから読む」を撤回）

### 4.4 デザイン作成インタフェース — DESIGNER（2026-12-26 決定・2026-12-27 レイアウト改修）

**場所: HUB Worker の静的ページ `/designer`**（/mapper と同じ配信機構・`designer-ui.ts`）。
理由: デザイン＝設定（ユーザー決定）であり中央管理したい。RUNNER は印刷ワーカー
なので、エディタは RUNNER に置かない（印刷用 PC への固定を避ける）。

**レイアウト（2026-12-27・hinogakuforms builder 風）**: header（id/name＋保存＋
テスト印刷）／認証バー／デザインバー ＋ **2カラム** — 左＝**キャンバス（コンテンツ
領域・券面プレビュー）**、右＝**aside（設定領域・ラベル設定＋文字サイズ＋行エディタ）**。
狭い画面（≤980px）では縦積み。

**機能（実装済み）**:

1. **デザイン一覧**: designs タブの一覧・新規作成・削除（複製は未）・選択で読込
2. **行エディタ**: 行の追加/削除（ON/OFF）。各行は
   - field（既知キー: よみがな・カテゴリ・受付番号・窓口・到着時刻・印刷時刻 ＋ 任意キー）
   - style: **size / bold / italic / underline**（§4.2 確定語彙）
   - prefix / text（固定文）・format（時刻など）
     **format 語彙（2026-12-27 確定）**: 日時トークン `YYYY / MM / DD / HH(hh) / mm / ss` を
     値内を置換（`MM/DD HH:mm` 等・リテラル文字はそのまま通る）。**ISO 日時風
     （YYYY-MM-DD 始まり）の値のみ**対象・それ以外は原文のまま（受付番号「001」等の誤変換防止）。
     designer プレビューは applyFormat() で同じ変換を適用し効果を確認可（参照実装）。
     実印刷への適用は RUNNER（P4）レンダラーが同じ語彙で実装する。
3. **ラベル設定**: widthMm / continuous / autoCut ／ **印刷方向 orientation（縦・横長）**
4. **プレビュー（キャンバス）**: HTML による近似描画＋**mm 定規と 1枚あたり寸法(mm)**。
   **orientation 対応** — 縦＝縦定規＋高さ、横長＝横定規＋「縦(テープ幅)×横」。
   （近似表示でよい・2026-12-26 確認済み。最終確認はテスト印刷）
5. **保存**: スキーマ検証（orientation 含む）→ designs タブへ書込（**書込時は
   cache 無効化**・mapping 保存と同じ方針）
6. **テスト印刷**: サンプル fields＋選択デザインでテスト job をイベントの印刷
   キューへ投入 → RUNNER 経由で印刷（**中央からテスト**できる）

**認証**: /mapper と同じ（token・password 欄入力）。トークン不要モードは
不要になった（エディタは HUB 側・常時オンラインなため）。

**mm サイズについて（難しくないか？→ 答え: 難しくない）**: サイズを mm で宣言する
方式（§4.2）により、行の高さ合算 = ラベル高さ(mm) を描画器が算出できる。
プレビューには mm 定規と「1枚 = 約 X mm」を出し、自動カット位置もこれに連動
させる。実機との最終ズレ（フォント描画差）はテスト印刷で確認する。

## 5. Windows/Linux 対応チェックリスト（RUNNER 本体）

現状 pure Node・依存ゼロで OS 非依存。残は次の小物:

- [ ] 起動ランチャ: `run.sh`（Linux）／`run.bat` または `run.ps1`（Windows）。
      現状の bash `sed` 付き起動コマンドをやめ、`.env` 読み上げ or ランチャ内 set で統一
- [ ] 設定の永続化: 環境変数依存をやめ `runner.config.json`（HUB_URL / EVENT_ID /
      PRINT_TRANSPORT / PRINTER_HOST(任意・自動検出の上書き) / デザイン既定値）＋ env 上書き、の順で解決
- [ ] printer 自動検出（§3.3）: 起動時・印刷失敗時・再接続時にサブネットプロード
- [ ] print-log.txt: `URL(..., import.meta.url)` 基準済みのため OK（Windows でも追記可）
- [ ] 終了処理: SIGINT は Node が Ctrl+C で拾うため OK。Windows で console 閉じ時の
      クリーンアップは best-effort で十分
- [ ] SSE 再接続・http サーバは両OSとも同一 API。差分なし

→ **RUNNER 本体の変更不要が目標**。差が出るのは起動部分のみ。

## 6. 稼働環境の配布（Node.js ランタイム同梱）

受付PC に Node をインストールする運用はしない。**B（SEA 単一実行ファイル）を
第一候補**として進め、うまくいかなければ **A（ポータブル同梱）にフォールバック**
する（2026-12-26 ユーザー決定）。

### 6.1 B: Node SEA — 実機検証済み（2026-12-26・Linux x64）

`/tmp/sea-spike` で実測した結果:

- **Node 26 の `--build-sea` が有効**（v25.5.0 追加）。postject 不要で
  1コマンドで実行ファイルを生成: `node --build-sea sea-config.json`
- **ESM エントリは `mainFormat: "module"` で動作確認済み**
  （Node 22 では ESM が CJS 扱いになり失敗したため、**Node 25.5+/26 を
  ビルドに使う**ことが必須）
- **ローカルモジュールの import は SEA 単体では不可**（`./lib/util.mjs` が
  `ERR_UNKNOWN_BUILTIN_MODULE` で落ちることを実測）。解決策は
  **`useVfs: true` ＋ `assets`** で、相対 import がバンドル資産内で解決
  されることを実測で確認済み（`hello SEA` 出力成功）
- 実測の注意:
  - 生成サイズは **約 150MB**（node＋V8 全体を含む）。SEA の宿命として許容する
  - Windows は出力に `.exe` 拡張子が必要。**未署名でも実行可能**だが
    SmartScreen の警告が出うる（将来 signtool 署名を任意対応）
  - cross-OS ビルドは不可（各OSでビルド）→ **GitHub Actions matrix
    （windows-latest / ubuntu-latest）で 2本 release 化**
  - SEA は Node 側でも stability 1.1（実験的）。ただし RUNNER は組み込み
    module のみ使用なので実運用リスクは低い

### 6.2 配布物の構成（B / A 共通）

- `runner.exe` / `runner`（B）または `node/`＋`runner/`（A）
- **`designs/` は配布物に含めない**。デザインは HUB 側で中央管理（§4.1）され、
  print_job に同梱されて届くため、RUNNER にローカルデザインは存在しない
- `runner.config.json`（ひな形）も隣に置く。HUB_TOKEN は同梱しない
  （会場ごとに secrets 相当を別置き・config or env）

### 6.3 A: ポータブル同梱（フォールバック）

公式 Node.js の展開済みバイナリ（win: .zip / linux: .tar.gz）＋ `runner/`＋
`run.bat`/`run.sh` を1アーカイブに。ビルド工程ゼロ・両OSとも「展開して実行」
だけ。Node バージョンも管理できる。B が破綻した場合の切り口。

- **AppImage / snap は Linux 専用の書式**で Windows には同等物がないため、
  どの方式でも OS ごとのアーカイブ2本になる（§6.1 の matrix 運用）

## 7. 実装フェーズ（案・design 確定後）

1. **P1 RUNNER 基盤**: 起動ランチャ（Win/Linux）・config ファイル・PRINT_TRANSPORT 切り口・**SEA ビルド設定（sea-config.json・useVfs）**
2. **P2 デザイン機構（HUB 側）**: ✅ **2026-12-26 実装・実機スモーク済** — config シート designs タブ
   （読/書/削＋validateDesign＋isolate cache）＋**DESIGNER ページ**（/designer・行エディタ・
   mm プレビュー・保存検証・テスト印刷投入）＋`/api/designs` GET/POST/DELETE/test＋
   `PrintJob.design` 同梱。スモークテストで **designs タブ header バグ**（自動作成時に
   header を書かず slice(1) で最初のデザインを読取から漏らす）を発見・修正済み。
3. **P3 選択＋配送（HUB 側）**: mapping への `printDesign` 追加＋MAPPER ドロップダウン、
   checkin/enroll がデザイン解決→print_job への `design` 同梱（cache 経由）。
   **システム項目の配线: ✅ 完了（2026-12-26）** — 窓口・到着時刻・**印刷時刻**を
   HUB が supply 済み。**印刷時刻＝窓口で処理した時刻**（ユーザー指定・RUNNER
   stamp 不要。checkin/enroll の enqueue で `nowIso` を log と共有し fields に同梱）。
4. **P4 RUNNER 描画器**: ✅ **2026-12-27 実装・テスト 11/11・mock 検証済** — renderer.mjs
   （デザイン JSON＋fields → LabelJob 命令列・DESIGNER プレビュー セマンティクス ミラー・
   DEFAULT_DESIGN フォールバック・ellipsis 切り詰め・graphics・portrait/landscape）＋
   バックエンド接口 print(label) 化＋runner.mjs 接続（test/reprint 含む）。
   mm→printer 単位換算（dpi）と実 PDL への写像は P5 実機校正に残（命令列はデザイン mm 空間・
   テープ軸写像規則は orientation が保持）。印刷時刻は HUB 供給済みのため stamp 処理は不要。
5. **P5 実機 transport**: Brother ラベル命令列の確定＋TCP 9100 送信＋**サブネット自動検出**（実機で printed 確認・dpi 校正）
6. **P6 配布かたまり**: GitHub Actions matrix で Win/Linux の SEA 実行ファイルを release 化（失敗時は A 方式に切替）
7. **P7 end-to-end**: M5 残作業の印刷 end-to-end 確認 → M7 リハーサルへ接続

## 8. 未決事項（相談ポイント）

- transport: ネットプリント一本・USB 廃止・**固定IPなし＝サブネット自動検出**で決定済み（§3）
- 自動検出の識別精度: **決定** — プロード→候補1件自動採用・複数件は管理画面で
  選択・保存。ポート変更は Brother QL にオプションなし（調査済み・§3.3）。
  mDNS 自動名寄せは将来拡張として予約
- 配布方式: **B（SEA）を第一候補**・実機検証済み（§6.1）・失敗時 A にフォールバック
- デザイン仕様: style 語彙は **size・bold・italic・underline で確定**（2026-12-26）。
  エディタ配置は **MAPPER（HUB）側で決定**・保管先は config シート designs タブ。
  プレビューは **近似＋mm サイズ表示で決定**。
  **券面項目の供給源も確定**（2026-12-26）: ① MAPPER 割当項目 ＋ ② システム項目
  （**窓口・印刷時刻**・複数人受付での判別用）。ON/OFF は行の追加/削除で。
  漢字氏名は印刷しない設計判断は維持。残りは**具体的なレイアウト・サイズ**の詰め
  （→ ディザイナー実装後にプレビューで詰める。実装は 2026-12-26 着手）
- 用紙: **連続用紙＋自動カットで決定**（2026-12-26）。長さはデザインごとに固定、
  長い文字で長さが変わることを避ける（行固定・切り詰めはデザイン側で凍結）
- Brother のラベル命令列（PDL）実装の範囲: **字体は printer 組み込み font で決定**
  （2026-12-26・不足が出たら検討）。命令列の詳細仕様は P4 で実機と照らして確定

## 9. 決定履歴

- 2026-12-26: ユーザー希望（Win/Linux 両対応・デザイン複数保持＋イベント毎選択・
  実装前に設計ドキュメントで相談）により本草案を作成。実装未着手。
- 2026-12-26: ユーザー決定 — ① network 環境は様々（ルータ/テザリング/家Wi-Fi）で
  サブネットが変わるため固定IP不可 → **サブネット自動検出**に変更。② printer の
  有線/無線は printer 側設定で環境依存（RUNNER は不問）。③ **USB はやめる**
  （OS依存コード増のため）。④ 稼働環境は Node.js 同梱で配布（§6・方式は未決）
- 2026-12-26: ユーザー回答 — ① 配布は **B（SEA）を試し、失敗時 A**。② 9100 混在は
  調査・決定（プロード＋管理画面選択・mDNS 予約）。③ style は **size・bold・italic・
  underline**（詳細は未詰め）。④ **連続用紙＋自動カット**・長さはデザイン毎固定。
  ⑤ 字体は **printer 組み込み**で決定
- 2026-12-26: SEA 実機検証（Linux x64・Node 26）— `--build-sea`＋`mainFormat: module`
  ＋`useVfs`/`assets` で ESM・ローカル import とも動作確認（§6.1）
- 2026-12-26: ユーザー「デザイン作成インタフェース includedか？なければそこから詰めたい」
  → 現状なしを確認のうえ §4.4 を提案として追加（当初は RUNNER 管理画面案）
- 2026-12-26: ユーザー回答 — エディタは **MAPPER（HUB）側**（デザイン＝設定・
  中央管理したい。RUNNER は印刷ワーカー。RUNNER 置だと印刷用 PC に固定される）。
  プレビューは近似でよいが **1枚あたり mm は知りたい** → 難なく、**mm 宣言方式**で
  対応（§4.2）。伴って **designs は config シート designs タブで中央保管・
  print_job に同梱・RUNNER は stateless** に改定（§4.1/4.3/6.2）。
  RUNNER 側エディタ案・トークン不要モードは撤回
- 2026-12-26: ユーザー — 券面項目の供給源を確定: **① MAPPER 割当項目 ＋
  ② システム項目（窓口・印刷時刻）**。複数人が印刷するため自分の券面を
  判別しやすくする。ON/OFF は行追加/削除で。**ディザイナー実装に着手**
- 2026-12-26: **P2 実装完了（HUB 側・未デプロイ）** — `sheets.ts`（designs タブ
  読/書/削＋validateDesign＋isolate cache）・`designer-ui.ts`（/designer ページ・
  行エディタ・mm プレビュー・保存検証・テスト印刷）・`index.ts`（/api/designs
  GET/POST/DELETE/test）・`event-room.ts`（PrintJob.design）。typecheck・bundle・
  wrangler dev 実機スモーク（config シート対象に insert→read→update→delete）まで実施。
  **designs タブ header バグ**（自動作成時に header 非書込→slice(1) で先頭デザイン
  を読取漏らす・upsert も i>=1 で consistent に miss）を発見・`ensureDesignsSheet`
  （作成＋header 書込）で修正・再検証済み。テストデータは config シートから除去済
  （designs タブは header のみ＝本来の初期化状態）。**印刷時刻の supply 配線・
  mapping printDesign・RUNNER 描画器は未（P3/P4）**
- 2026-12-26: ユーザー「**印刷時刻は窓口で処理した時刻で良い**」→ checkin/enroll の
  enqueue で `nowIso`（窓口処理時刻）を受付ログと共有し、fields に **印刷時刻＝nowIso**
  を同梱（到着時刻も同値）。RUNNER stamp 不要に。typecheck・bundle pass。**残は
  mapping printDesign＋配送・RUNNER 描画器（P3/P4）**
- 2026-12-27: ユーザー依頼 — ① **hinogakuforms 風の 2 カラムレイアウト**（コンテンツ
  領域＝券面プレビュー／設定領域＝ラベル設定・サイズ・行エディタ）に改修。② **印刷
  方向 orientation（portrait/landscape）** を追加し横長印刷に対応。実装（designer-ui.ts
  全面改修＋sheets.ts orientation スキーマ/検証）し、ローカル実測（縦・横長 both 描画・
  横長は offsetWidth 計測バグを修正）→ **本番デプロイ済（Version c9e3b869）**。実
  プリンタへの orientation 写像は P4 で確定。
- 2026-12-27: ユーザー依頼 — **各行をテキストボックス化して自由配置**（drag＋グリッド吸着＋
  配置モード＋寄せ）。実装: DesignRow に xMm/yMm/wMode(fit|mm|roll)/wMm/align(left|center|
  right) 追加＋validateDesign 検証。キャンバスを drag 配置エディタ化（tbox 選択・posPanel・
  gridStep 1/2/5/10・orientation 対応・旧デザインは縦積みへ自動移行）。ローカル実測（選択・
  position panel・API 往復・不正値 400）→ **本番デプロイ済（Version 0da3f126）**。
  「氏名の下によみがな」等の任意配置が可能に。実プリンタ写像は P4 で確定。
- 2026-12-27: ユーザー依頼 — ① 重なり時に下のテキストが見えるよう**選択ハイライトを半透明**
  化（`.tbox.sel` background → rgba(37,99,235,0.15)）。② **空きエリアクリックで選択解除**
  （onDown で ticketWrap 内の非ボックスクリック → selectedIdx=null）→ ハイライトなしの
  クリーンなプレビュー。ローカル実測（重なり描画・選択・空きクリックで解除）→ **本番
  デプロイ済（Version 732208fe）**。
- 2026-12-27: ユーザー依頼 — プレビューの**表示倍率変更**＋**横幅 fit**（スマホの横.scroll 対策）。
  実装: ズーム段階 ZOOM_STEPS=[.25,.5,.75,1,1.5,2,3]（−/＋ボタン・倍率%表示）、
  「横幅に fit」チェック（ON で利用幅に合わせ scale 自動・zoom 無効化・resize 時再計算）。
  drawBoxesAt(scale) に描画分割（fit ボックス mm 幅は scale 不変のため計画/最終パス一致）。
  ドラッグは currentScale 使用で倍率追従。ローカル実測（倍率 100→150%・mobile 405px で
  fit 62%・zoom button disabled）→ **本番デプロイ済（Version 2eb9dbb8）**。
- 2026-12-27: ユーザー依頼 — **画面が狭いとき自動で fit ON**。実装: autoFitCheck()（fit OFF かつ
  券面が利用幅超えなら fit 自動 ON）を デザイン読込（loadDesignIntoEditor）と resize で呼ぶ。
  zoom 変更では呼ばず意図的ズームインの誤発火を防止。resize は fit 時のみ再計算（zoom 時券面pxは
  画面幅非依存）。ローカル実測（mobile 405px 読込で fit 自動ON・62%、desktop fresh は fit OFF・
  zoom 可）→ **本番デプロイ済（Version bcfdb879）**。
- 2026-12-27: ユーザー依頼 — **右asideの省スペース化**。行エディタ（全行×入力カード）を
  ①ボックスリスト（全ボックスを1行ずつ選択可・重なり後も選択可・max-height 230px スクロール）
  ＋②「選択中1件の詳細」パネル（内容・スタイル・位置を一体化）へ置換。位置入力（旧 posPanel・
  キャンバス下）は詳細パネルへ統合しキャンバスは純粋ビジュアルに。＋行追加／選択を削除ボタン。
  selectRow は canvas クリックとリスト共通（idx 任意・重なり奥のボックスもリストで選択可）。
  テキスト入力は caret jump 回避のため詳細再構築しない（source/wMode 切替時のみ再構築）。
  ローカル実測（リスト描画・canvas 選択→詳細・index 切替・選択解除で詳細非表示）→
  **本番デプロイ済（Version c08b2685）**。
- 2026-12-27: ユーザー依頼 — **処理中ボタンに反応表示**。runBusy(btn, fn) helper 追加:
  非同期処理中「処理中…」表示＋disabled（多重クリック防止）、完了（success/error/network）で
  元ラベル＋有効復元。対象: 保存/テスト印刷/デザイン読み込み/イベント読み込み/削除（5ボタン）。
  selectDesign は promise を返り、loadDesigns の busy がデザイン描込まで継続。
  検証: エラー応時でもボタン復元（stuck なし）を実測・実 worker は /api/designs ~1s で「処理中…」可視。
  **本番デプロイ済（Version 08793e8a）**。
- 2026-12-27: ユーザー依頼 — **スピナー追加＋全ページUI整合・良いパターンの輸入**。
  ① スピナー: 処理中ボタンに `button.busy::before`（currentColor の回転リング・@keyframes spin）
  ＋runBusy が .busy クラス付与→「処理中…」＋disabled→完了で復元。designer の runBusy に統合。
  ② 整合: enroll（loadCatalog/loadEvent/submit）／mapper（loadCatalog/loadEvent/save）／
  catalog（saveBtn/reloadBtn）の非同期ボタンにも runBusy＋スピナーを適用（同一 CSS・helper を各ページに）。
  ③ 輸入: catalog の `.catch`（ネットワークエラー可視化）を designer/enroll/mapper の api() に
  移植（`.catch` → {status:0,json:{error}} で既存の res.status!==200 分岐がエラー表示）。
  catalog loadCatalog に try/catch 追加。landing は login/logout のみ（遷移系・对象外）。
  検証: 全ページ typecheck＋JS syntax OK・スピナー渲染（幅変化で ::before 確認）・runBusy 対象ボタン網羅。
  **本番デプロイ済（Version 3b3281e7）**。
- 2026-12-27: ユーザー指摘 — 状態メッセージ（.status）が①永続（消えない）②インライン挿入で
  以降の表示が動く（レイアウトが押される）。対応: **トースト方式**へ全面切替。toast(msg, ok)
  を新設（position:fixed・画面右下・stacking・success 4s / error 7s で自動消去＋フェードアウト）。
  旧 show(el/id, msg, ok) は toast(msg, ok) へ委譲（呼び出し側無改修）。コンテナ #toastWrap は
  初回 toast() で自動生成（HTML改修不要）。全5ページ（designer/enroll/mapper/catalog/landing）に
  同一 CSS・helper 導入。旧 .status div は hidden のまま温存（catalog hide() 参照があるため
  削除不可・no-op）。ローカル実測（トースト渲染・非干渉・自動消去）→ **本番デプロイ済
  （Version 61751e7d）**。
- 2026-12-27: ユーザー依頼 — **イベント由来の固定表示**（イベント名を券面に出したいが固定だと
  他イベント使い回し不可・カラム被りも却下）＋**単純固定文字**（「氏名」ラベル）。解決:
  ① イベント由来は**システム項目化** — resolveEventTitle(env,sa,code)（catalogCache 共有・5分TTL）
  を新設し、checkin/enroll/test-print の print job fields に `イベント名`（catalog title）＋
  `イベントコード` を注入（窓口/時刻 と同じ仕組み）。designer は field キー参照可（SYSTEM_KEYS 追加）。
  → デザインは 1 作で全イベント使い回し可・カラムhack不要・イベントごとに値が解決。
  ② 単純固定文字は**既存 source:text**（＋field 行の prefix）で対応可。designer のソース選択を
  「field（データ欄）／text（固定文字）」に再ラベルして discoverability 改善。
  検証: test-print で job.fields に イベント名='トークフォークダンス 受付管理簿（フラットシート）'・
  イベントコード='tfd2026' が実解決を確認（catalog 実データ）。**本番デプロイ済（Version c413f2e7）**。
- 2026-12-27: ユーザー報告 — 詳細パネルの**固定文入力が隣と重なる＋入力できない**。原因2つ:
  ① 詳細パネルの入力が既定幅（size≈20）で flex 枠（min-width:105px・flex:1）からはみ出し隣と重複。
  ② `source=field` のとき dText（固定文）を `disabled` にしていたため入力不可・紛らわしい。
  対策: ① CSS `.detailGroup select, .detailGroup input { width:100% }` で枠内に収める。
  ② disabled を廃止し **source 連動で非表示切替**（field→gField/gPrefix/gFormat 表示・gText 非表示、
  text→その逆）。renderDetailPanel で gField/gPrefix/gFormat/gText の style.display を切替（HTML に id 付与）。
  → 固定文は source=text のときのみ表示・入力可。field のときは非表示で混同なし。重なり解消。
  検証: 開発ページで field 行選択（固定文非・重なりなし）／text 行選択（固定文表示・**「氏名（保護者）」と
  入力成功・プレビュー反映**）を確認。**本番デプロイ済（Version b2f9cdbc）**。
- 2026-12-27: ユーザー依頼 — **グラフィック要素（区切り線／枠線／角丸）でデザインを引き締たい**。
  解決: **GraphicElement** スキーマ＋designer グラフィック UI＋プレビュー描画（実印刷は P4 へ先送り）。
  ① スキーマ: `{ kind:"line"|"box", xMm, yMm, widthMm, heightMm?, thicknessMm?, cornerRadiusMm? }`。
  `TicketDesign.graphics?: GraphicElement[]` 追加。validateDesign 拡張: graphics 配列・kind enum・
  x/y≥0・width>0・**box は heightMm>0 必須**・thickness>0（任意）・cornerRadius≥0（任意）。
  ② designer: aside に「グラフィック（線／枠）」セクション（＋線／＋枠（box）／選択を削除）＋graphicList
  ＋詳細パネル（x／y／幅・長さ／高さ／太さ／角丸・step 0.5、線は高さ・角丸を非表示）。oninput で
  反映＋renderCanvas のみ（caret jump なし）。newGraphic は nextFreeY() で既定 y 配置。
  ③ プレビュー: `.tgraphic { position:absolute }`（.tbox と同じ配置機構・#ticket 相対）— line は背景バー
  （#222・height=max(1,th×scale)）、box は border＋borderRadius（mm×scale）。size 計算（maxRight/maxBottom）
  に graphic も加味 → 券面高さが伸びる（line: y+th、box: y+height）。
  ④ 保存/読込: collectDesign が graphics を出力（line: x/y/幅/太さ、box は height/角丸も truthy のときのみ）、
  loadDesignIntoEditor が復元（既定 thickness 0.4／radius 0）＋renderGraphicList/Detail 呼び出し。
  ⑤ **実印刷は P4 へ先送り**（RUNNER ラスタ描画・レンダラー未構築）。現状は designer＋プレビューのみ。
  検証: API ラウンドトリップ（dev で line＋box 永続・heightMm 無しの box は 400）・designer 実測
  （＋線で nextFreeY に正しく追加・線詳細は高さ/角丸非表示・券面高さ 28→44mm で graphic が sizing に反映）。
  配置バグ（.tgraphic に position:absolute が無く left/top 無効）を修正し dev で確認のうえ本番反映。
  **本番デプロイ済（Version 26303955）**。
- 2026-12-27: ユーザー依頼 — **線／枠もテキストボックスと同じようにドラッグでサイズ変更したい**。
  実装: graphic のドラッグ操作を .tbox と同じ mousedown/mousemove/mouseup 経路に統合。
  ① **本体ドラッグ＝移動**（x/y 更新・グリッド吸着対応）。onDown に `.tgraphic` 分岐追加
  （drag={gIdx, mode:"move"|"resize", x0,y0,w0,h0,…}）、onMove/onUp も gIdx 分岐で graphic 対応。
  ② **右下の青丸ハンドル（.ghandle）ドラッグ＝サイズ変更**（線は幅／枠は幅×高さ・吸着時はグリッド
  ステップ・最小 1mm クランプ）。ハンドルは drawBoxesAt で全 graphic に常時生成し、CSS
  `.tgraphic.sel .ghandle{display:block}` で選択時のみ表示（cursor:nwse-resize）。
  ③ 選択ハイライト: updateHighlight が .tbox に加え .tgraphic（data-gidx・selectedGIdx）も toggle
  （.sel = 青破線アウトライン）。selectGraphic も updateHighlight を呼ぶ。
  ④ 空きエリアクリックの選択解除が selectedGIdx もクリア＋ graphic 詳細も非表示に。
  ドラッグ終了（onUp）は renderGraphicDetail で詳細入力欄に反映。
  検証: tsc＋JS syntax OK・dev 実測（枠内クリック→「Graphic #2 を選択中」、線クリック→「#1 を選択中」
  ＋線詳細は高さ/角丸非表示・スクショで選択線の青破線＋右端ハンドル渲染を確認）。
  **本番デプロイ済（Version 33e43ff2）**。
- 2026-12-27: ユーザー質問 — **フォーマット（format）の使い方が分からない。到着時刻に入力したが
  そのまま表示されるだけ**。原因: format は「宣言」のみで実適用されておらず、プレビューでも
  値の後に `[hh:mm]` 注記として表示されるだけだった（実適用は P4 RUNNER 予定・未実装）。
  対策（プレビューで実効させる・参照実装）:
  ① **format 語彙を確定**: 日時トークン `YYYY/MM/DD/HH(hh)/mm/ss` を値内を置換（リテラル通し可）。
  ② **applyFormat(val, fmt)**: ISO 日時風（YYYY-MM-DD 始まり）の値のみ変換・他は原文のまま
  （受付番号「001」が日付と誤解釈されるバグを regex で防止・実測で確認）。rowText は
  `[fmt]` 注記をやめ applyFormat で実適用。
  ③ **SAMPLE の到着時刻/印刷時刻を ISO に変更**（サーバー実運用＝toISOString() と一致させ、
  format の効果が見えるように。未指定時は ISO 原文表示＝実印刷と同じ誠実なプレビュー）。
  実印刷への適用は RUNNER（P4）が同じ語彙で実装（docs §4.2 語彙を確定記載）。
  検証: tsc＋JS syntax OK・applyFormat 単体テスト（hh:mm→10:23／MM/DD HH:mm→12/27 10:23／
  YYYY年MM月DD日→2026年12月27日／001・よみがなは原文維持）。**本番デプロイ済（Version f7a30ac4）**。
- 2026-12-27: ユーザー依頼 — **重なりで裏側に回ったテキスト／線を選択しやすく**。例示（z-order 入替・
  非表示・2回目クリックの透過）は参考までに、実装は**幾何ヒットテスト＋重なり集合を回す選択**に決定。
  ① **onDown を幾何ヒットテストへ**: DOM イベントターゲット（`closest`）をやめ、#ticket の子要素
  （.tbox/.tgraphic）全部の getBoundingClientRect でクリック点を含む对象を**手前順**（DOM 逆順）に収集。
  線はヒット枠を上下 ±4px 拡張（data-kind="line"・薄い線の掴み易さ）。ハンドル（.ghandle）クリックは
  従来どおり その graphic のサイズ変更ドラッグ（ハンドルは箱の外なので幾何テストでは取れないため特例）。
  ② **重なり透過選択**: その地点の重なり集合（hits・手前順）に「現在の選択」がいる →
  クリックで次の奥の对象へ（末尾なら手先へ周回）。座標依存（同一点検出）ではなく**集合所属**で判定
  するためレイアウト変動に強い。選択が重なり集合にいない／1对象のみ → 手前を通常選択（従来動作）。
  ③ **気づき（discoverability）**: selInfo に「（N对象重なり・同一点再クリックで奥へ）」を先頭表示
  （1回目のクリックで重なり数を伝え、2回目クリックで奥へ回る操作を案内）。プレビュー見出しにも
  「重なりは同一点を再クリックで奥の对象へ」を追記。
  ④ **バグ2つ修正**: (a) selInfo が長いと canvasBar（flex-wrap）が折り返し券面が動く→
  `#selInfo { flex:1 1 auto; min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }`
  で1行固定。(b) selectRow/selectGraphic が互いの選択をクリアせず重なり判定が誤对象を指す→
  排他化（片方を set するとき他方を null＋両詳細パネルを再描画）。
  検証: tsc＋JS syntax OK・dev 実測（重なり3对象の一点を連続クリック: Graphic #1 → ボックス1 →
  Graphic #1 と周回・ヒント表示確認・シート高/位置はクリック間で不変）。**本番デプロイ済（Version 3a9364e6）**。
- 2026-12-27: ユーザー報告 — **スマホ（狭い表示幅）でクリック時メッセージによりプレビュー位置がズレる**。
  原因: selInfo が canvasBar（flex-wrap）内にあり、狭い幅では折り返し行数がメッセージ長で変わり、
  bar 高さがクリック間（空→メッセージ・メッセージ長短）で変化 → 券面が上下に動っていた。
  前回（3a9364e6）の nowrap+ellipsis 単独ではbar内の折り返し自体を止めきれなかった。
  対策: selInfo を **canvasBar から独立した固定行数の行**へ移設 —
  HTML: bar 内の `<span id="selInfo">` を削除し、bar と ticketWrap の間に
  `<div id="selInfo" class="muted selLine">` を新設。
  CSS: `.selLine { display:block; min-height:1.6em; line-height:1.6em; white-space:nowrap;
  overflow:hidden; text-overflow:ellipsis; margin:2px 0 6px; }` — **min-height で空でも1行分を
  常時予約**し、nowrap+ellipsis で任意幅1行固定。bar の折り返しと無関係に券面位置が不変。
  検証: tsc＋JS syntax OK・mobile viewport（405px・fit 62%）実測: クリック前後で ticket top
  663px 不変（メッセージ表示・周回選択とも）・bar 内 span 消滅を確認。**本番デプロイ済（Version 9b4b5ab1）**。
- 2026-12-27: ユーザー依頼 — **目的レイヤーをクリックするだけで、その場でドラッグになるのはストレス**。
  同一点クリック＝レイヤー切替は維持しつつ、**マウスを離した後に少し離れた場所をクリックしても
  選択中レイヤーをドラッグできる**ように。
  実装（onDown の選択判定を3分岐に）:
  ① **同一点（前クリック±8px）かつ重なり集合** → 次の奥の对象へ切替（従来どおり周回）。
  ② **少し外れ（前クリックから8px超）かつ 選択中对象の矩形内**（線は上下±4px）→
  **選択中をそのままドラッグ**（切替えない・selEl = 選択中要素を kids 走査で取得・クォート nests 回避）。
  ③ それ以外 → 手前を通常選択（従来）。
  選択の持続: lastClickXY（画面px）を mousedown ごとに記録・空きクリック/ハンドルで null リセット。
  検証: tsc＋JS syntax OK・dev 実測（重なり3对象: 同一点×3で G0→R1→R0 周回 → **30px 横外れクリックで
  DRAGR0（選択中地域をドラッグ・切替えず）** → 空きクリックで解除 → 同一点で周回再開 G0→R1 を確認）。
  デプロイ注意: 1回目の deploy が旧コードを配信中だったため（edge/race 疑い）**再デプロイで解決**
  （本番 size 49645 = dev と一致・selEl/lastClickXY マーカー確認）。**本番デプロイ済（Version 0a1ecaee）**。
- 2026-12-27: ユーザー依頼2点 — **① デザインごとのグリッド幅を覚えておき読込時に復元**（続きの編集で
  グリッド幅が違い想定外に多数の对象が動き、戻しても同じ位置に戻らない問題）、**② 元に戻す機能（Ctrl+Z）**。
  ① **スキーマ拡張**: TicketDesign に `gridMm?: number`（正の数値・validateDesign 検査・省略時5）。
  collectDesign が gridStep の現在値を保存・loadDesignIntoEditor が `setGridStep()` で復元
  （select に無い値は5へフォールバック）。グリッド幅変更自体も履歴へ（onchange で pushUndo）。
  ② **Undo/Redo**: スナップショット＝JSON.stringify({rows, graphics, gridMm})（HIST_MAX=50・push で redo クリア）。
  記録ポイント: ドラッグ開始時 pendingSnap（onUp で moved のときのみ push）／入力1 keystroke
  （dField/dText/dPrefix/dFormat・bindGraphicInput）／行・graphic 追加削除／グリッド幅変更。
  読み込み・新規では履歴クリア（新しい基準）。restoreSnap は選択 index の範囲外ガード＋全パネル再描画。
  キー: Ctrl/Cmd+Z＝undo・Ctrl+Shift+Z／Ctrl+Y＝redo（toast で結果通知・「元に戻せる操作がありません」等）。
  検証: tsc＋JS syntax OK・dev 自己テスト（gridMm:10 読込→select 10 復元／行追加→Ctrl+Z→行数2→
  Ctrl+Shift+Z→3／固定文入力→Ctrl+Z→原文・toast 3件）／API 往復（gridMm 保存→一覧で 10 確認・
  gridMm=0 は 400「gridMm は正の数値である必要があります」）。**テストdesign gridtest は実Sheets へ
  挿入されたため DELETE /api/designs?id=gridtest で削除済み（一覧は test1 のみ）**。
  **本番デプロイ済（Version 85ae46ac・size 52064 = dev 一致・doUndo/setGridStep/ctrl+z マーカー確認）**。
- 2026-12-27: ユーザー依頼 — **文字サイズ欄は設定後ほぼ編集しないので、編集したい時だけ細かい設定欄
  を表示したい**。実装: サイズ欄を「読み取り専用概要＋編集パネル（既定非表示）」の2層に分割 —
  HTML: `#sizeSummary`（class muted・常時表示）＋ `#sizeEditPanel`（hidden 既定・sizeList＋addSize を内包）
  ＋ `#sizeEditToggle` ボタン。renderSizes は概要にも「large 9mm ・ base 6mm ・ small 5mm」形式の
  一覧文本を生成。トグル: 開くと panel.hidden=false・summary.hidden=true・ボタン文言「編集を閉じる」、
  閉じると逆（「サイズを編集」）。開閉状態はセッション中保持（デザイン保存对象ではない）。
  検証: tsc＋JS syntax OK・dev 実測（既定 closed＋概要表示→トグルで開き入力欄3組＋「編集を閉じる」→
  閉じで概要＋「サイズを編集」へ復元・title の panel/sum 値でも確認）。
  運用メモ: このセッションでは visual-browser のワークスペース相対パス解決が壊れ（DNS エラー）、
  `python3 -m http.server` 経由（http://127.0.0.1:8792/…）でテストした。pkill は自分のコマンドラインに
  マッチして自我殺したためパターンを `879[2]` 形に細工した。**本番デプロイ済（Version 924ba6ef・
  size 52706・sizeEditPanel/sizeEditToggle/sizeSummary マーカー確認）**。
- 2026-12-27: ユーザー報告（スクリーンショット付）— **サイズ追加／編集を閉じる のボタンがくっついている**。
  対策: 編集パネル（#sizeEditPanel・addSize 含む）とトグルボタン（#sizeEditToggle）を
  **縦 flex ＋ gap:10px の容器**（`display:flex;flex-direction:column;gap:10px`）で包んだ。
  パネル hidden 時は gap 効かずトグルのみ（余白なし）、開時は addSize との間に 10px。
  検証: tsc＋JS syntax OK・static 配信（http.server 8793）実測で addSize.bottom→toggle.top
  **GAP=10px OK**（座標 531+37=568 → 578 でも確認）。コンソールの supabaseUrl エラーは
  worker 環境変数なしの static 配信由来の副作用で本番無関係。**本番デプロイ済（Version be572f14・
  size 52771・gap 容器マーカー確認）**。
- 2026-12-27: ユーザー報告（スクリーンショット2枚）— **ボタンが横長（幅いっぱい）になった**。
  原因: 前項の縦 flex 容器。flex の子要素は既定で cross 方向（幅）いっぱいに引き伸ばされる
  （align-items:stretch）ため、トグルボタン（容器の直接の子）が full 幅になり addSize のみ
  自然幅のままだった。対策: 容器を撤去し、トグルに `style="margin-top:10px"` を付けた
  （margin 方式なら自然な幅を維持しつつ間隔だけ効く・hidden 時の余白も最小）。
  検証: tsc＋JS syntax OK・static 配信（http.server 8794）実測: addSize 97px／toggle 110px
  （aside full 464px に対して自然幅）・GAP=10px を title マーカーで確認。**本番デプロイ済
  （Version 2516b64c・size 52730・margin トグルマーカー有／flex 容器マーカー消滅確認）**。
- 2026-12-27: ユーザー提案 — **サイズ追加／編集を閉じる を同一行に（OK/Cancel 的な操作行）**。
  採用。実装: 2ボタンを `#sizeBtnRow`（display:flex;gap:10px;margin:10px 0・**flex:1 なしで自然幅**）
  へ。addSize は既定 hidden（閉時はトグルのみ表示）・open 時だけ表示。トグルハンドラで
  panel/summary/addSize の hidden を同時に切替。btnRow クラス（flex:1 で引き伸ばす）は使わず
  独自 style の行にして横幅いっぱいの事故を再発させない。
  検証: tsc＋JS syntax OK・static 配信（http.server 8795）実測: 閉時 addHidden（トグル110px自然幅）／
  開時 sameRow（top 一致）＋横 GAP=10px／再閉じ addHidden。**本番デプロイ済（Version 50b1264f・
  size 52843・sizeBtnRow/addSize-hidden/handler マーカー確認）**。
- 2026-12-27: ユーザー質問＋依頼 — **designer はどこで作られているか／vms.hinogakuenpta.org の
  メニュー項目として扱いたいか／他画面と同じ行移できるメニューがほしい**。
  現状の整理: designer は **hub Worker（workers.dev /designer）** 配信・vms.hinogakuenpta.org は
  **Nuxt アプリ（hinogaku-vms-web・vms/）** が所有（2026-12-25 の移行判断・hub は workers.dev のみ）。
  実装（両方向の行移メニュー）:
  ① **vms 側**: nav（layouts/default.vue）に「券面デザイナー」項目追加（/designer へ）。
  新ページ `app/pages/designer.vue` = **hub の /designer を iframe 埋込**
  （height calc(100vh-13rem)・min 900px・枠線）＋「別タブで開く」フォールバックリンク。
  hubUrl は runtimeConfig.public（NUXT_PUBLIC_HUB_URL ?? workers.dev）。埋込可否の実測前提:
  hub に X-Frame-Options/CSP frame なし・Nuxt に CSP 設定なし（grep で確認・2026-12-27）。
  認証: /designer は役員 middleware の背後（未認証は /login へ 302＝ルート登録の証拠）。
  designer 自身の auth（HUB_TOKEN／役員JWT）は iframe 内（workers.dev origin の localStorage）で動く。
  ② **hub 側**: designer ヘッダーに「← VMS メニュー」リンク（href=vms ルート・**target=_top** で
  iframe 埋込中も脱出して vms nav へ戻れる・単独アクセスでも同窓で vms へ）。
  検証: hub tsc＋JS syntax OK・vms `npm run build` 成功（nav「券面デザイナー」が client bundle に存在）／
  両デプロイ（hub Version 9101df7b・vms Version 9c63b5fc）／本番 curl: hub ページに back-link 有・
  vms /designer は未認証 302→/login（404 でない＝登録確認）・vms ルート 200。
  ログイン後の nav 表示と iframe 描画はユーザー実クリックで最終確認してほしい（自動認証は不可）。
- 2026-12-27: ユーザー報告 — **iframe 内で接続拒否・別タブで `vms.hinogakuenpta.org/undefined/designer` 404**。
  原因: `useRuntimeConfig()` の返り値は `{ private, public }` 構造なのに
  `const { hubUrl } = useRuntimeConfig()` と**最トップレベルで分解**していたため hubUrl＝undefined →
  iframe src とフォールバック href ともに `"undefined/designer"`（相対）＝vms host の 404 が
  iframe 内の「接続拒否」風表示にもなっていた。
  修正（vms/app/pages/designer.vue）: `const cfg = useRuntimeConfig(); const hubUrl = cfg.public.hubUrl || '<workers.dev 既定>'`
  （public 階層から正しく取得＋欠落時フォールバック）。
  検証: vms 再ビルド＋デプロイ（Version a65b5016）・.output の server/client 両 bundle に
  workers.dev URL 存在／旧壊れパターン消滅／未認証 302→/login 維持。埋込自体は hub に
  X-Frame-Options/CSP frame 不在のため成立（frame-test 実ページは snapshot ツールが iframe 内を
   たどらないためユーザー実クリックで最終確認）。
- 2026-12-27: ユーザー報告＋提案 — **iframe 内は未ログインのまま・Google ログインが slack2mail へ転送。
   iframe より Cloudflare ルーティングが良くないか**。調査で iframe 方式の構造的問題を確認：
   iframe 内（workers.dev origin）は vms の Supabase セッションを見えず、designer 側の Google ログインは
   redirectTo＝workers.dev を Supabase に渡すため**許可リスト外＝Site URL（slack2mail 旧アプリ）へ転送**される。
   採用（ユーザー提案通り・サーバー側ルーティング）: **iframe を廃止し同一オリジン配信** —
   ① `vms/server/middleware/designer.ts`: GET /designer を hub の HTML として配信（content-type text/html）。
   ② `vms/server/utils/worker.ts` に `proxyHub(event, path)`（**呼び出し側 Authorization をそのまま通す**・
      server token 注入なし・status/body 透過）＋`hubQuery(event)`（**h3 v1.x は event.url が
      deprecated/undefined（workerd で ERR_INVALID_URL）→ getQuery() 経由で "?a=b" 再構築**）。
   ③ プロキシルート: server/api/designs.{get,post,delete}.ts・designs/test.post.ts・
      ledger/catalog.get.ts（designer が同一オリジンで叩く 4 path を hub へ中継）。
      ネストファイルの import は `../../utils/worker`（2 階層分注意・ビルドで検出）。
   ④ nav は NuxtLink ではなく **`<a href="/designer">`**（フルページナビ＝middleware 配信へ入る）。
      旧 iframe ページ app/pages/designer.vue と runtimeConfig.public.hubUrl は削除。
   認証効果: 同一オリジン化で **designer の supabase-js（vms と同一プロジェクト）が localStorage の
   標準セッションキーを読める** → vms ログイン済みなら**デザイナーはログイン済みのまま表示**
   （token 入力／Google ボタンは非表示）。未ログインでも Google ログインは redirectTo＝vms ドメイン
   （Supabase 設定済）になり slack2mail 転送しない。データ API の認可は hub 側が実施（未認証 401 透過）。
   検証: build 成功＋deploy（Version d2308a44）・本番 curl: /designer 200 HTML・
   /api/designs 401・POST /api/designs/test 401・/api/ledger/catalog 401（＝hub の 401 透過確認）／
   GET /api/designs/test の 302→/login は POST 限定 route への GET フォールバック（無害）。
   初回 curl の 500 は edge 伝播遅延（local preview・本番再確認で 401 正常）。ログイン後の実表示は
   ユーザー実クリックで最終確認（自動認証不可）。- 2026-12-27: ユーザー報告2点 — **① /designer に menu がなく未ログイン appearance（HUB_TOKEN 入力表示）。
  ② spinner 導入時に他画面へ toast も入れたのか確認**。
  ①a **menu 注入**: vms middleware（designer.ts）が hub HTML の `<body>` 直後に vms ナブ風バーを注入
  （Hinogaku VMS＋ホーム/catalog/MAPPER/ENROLL＋右端「券面デザイナー」表示・自己完結 inline style。
  hub HTML に vms の Tailwind はないため class ではなく style 属性。サーバー側で user 参照不可のため
  リンクのみ＝未ログインで押した画面は各自 /login へ）。
  ①b **認証の可視化**: designer の initLogin を applyOfficerSession(session) へ refactor ＋
  getSession() 復元＋**onAuthStateChange(SIGNED_IN)** 追加＋失敗理由を authStatus へ明示
  （「会員判定に失敗しました: …」／「ログイン済みですが hinogaku 会員ではありません…」）。
  旧コードは q.error と非会員を**黙って return** しており、セッションはあるのに未認証 appearance
  になる経路があった（今回の報告の有力原因）。
  ② 回答: toast／spinner は **designer（hub）のみ**。vms の各画面はページ内の inline メッセージ
  （saveMsg 等）方式で、toast ではない。統一が必要なら別途対応（未着手・ユーザー確認待ち）。
  検証: hub tsc＋JS syntax OK・vms build OK・両デプロイ（hub 3d6d36e5・vms e2f6b3c2）・
  本番 curl: vms /designer に nav 注入（マーカー＋catalog リンク）・hub /designer に
  applyOfficerSession／診断文言確認。ログイン後の認証引き継ぎと menu 表示はユーザー実クリックで最終確認。
- 2026-12-27: ユーザー報告 — **designer 内で Google ログインは成功するが、他ページ（vms）でログイン
   していてもデザイナーは未ログインのまま**。原因: vms 側 @nuxtjs/supabase は `useSsrCookies: true`
   （既定）でセッションを **cookie**（@supabase/ssr・createBrowserClient）に保持するのに対し、
   designer の supabase-js（CDN・createClient）は **localStorage** を読むため同一視されなかった。
   対策（hub/src/designer-ui.ts）: `bridgeCookieSession()` を新設し initLogin の getSession() の
   前に実行 — 同一オリジン（vms.hinogakuenpta.org）で読める cookie から「session 型 JSON
   （access_token＋expires_at＋user）」を走査して検出（URL-encoded JSON と base64 の両対応・
   cookie 名に依存しない）、designer の supabase-js StorageKey（`sb-<host先頭ラベル>-auth-token`・
   supabase-js v2 の formula）の localStorage へコピー。**自分のセッションが既にある場合は触らない**。
   検証: node 単体テスト4ケース（JSON copy／既存保持／base64 copy／非session誤検知なし）すべて OK・
   hub tsc＋JS syntax OK・本番デプロイ（Version 3d28419a・bridgeCookieSession マーカー2件確認）。
   実環境の引き継ぎ（vms ログイン→designer 認証済み）はユーザー実クリックで最終確認。
- 2026-12-27: ユーザー報告 — **cookie→localStorage ブリッジは効果なし（vms ログイン済みでも designer
   は未認証）**＋質問3点（cookie vs localStorage どちらが secureか／保管場所が分かれた理由／
   コピーではなく統一すべきか）。
   **真の原因**: vms 側セッション cookie は **HttpOnly**（@supabase/ssr の server 設定）ため
   クライアント JS（document.cookie）から**不可視**。旧 bridge は JS 側で読もうとしていたため
   構造的に見えなかった。サーバーは HttpOnly cookie を**読める**（リクエストヘッダーとして届く）。
   **対策（cookie 方式への統一・v2）**:
   ① vms middleware（designer.ts）: リクエスト cookie から session 型 JSON を走査して抽出
   （readSessionFromCookies・URL-encoded／生JSON／base64 対応・名前非依存）し、ページへ
   `<script>window.__SB_SESSION = …;</script>` を注入（nav と同時・<body> 直後）。
   ② hub designer-ui: initLogin が `window.__SB_SESSION` を supabase-js **setSession** で採用 →
   getSession 链へ（会員判定は従来どおり）。**bridgeCookieSession は廃止**（HttpOnly 不可視で無効）。
   ③ 質問への回答（docs 本文）: HttpOnly cookie は XSS 耐性で localStorage より secure（JS 読取不可・
   CSRF は SameSite で緩和）。保管場所が分かれたのは「認証チェックがどこで行われるか」の違い
   （vms＝サーバー側認証必須→cookie／designer 旧来＝純クライアント→localStorage）。
   統一方針＝**cookie（vms 方式）へ統一**し、クライアント側コピーは廃止（サーバー注入が唯一の経路）。
   検証: local preview＋curl（cookie ありで注入 script 1件・なしで0・base64 対応）／本番でも同確認
   （cookie あり1・なし0）。deploy: hub ec15a005・vms 40d8bef6。実環境の引き継ぎはユーザー実クリックで最終確認。
- 2026-12-27: ユーザー報告（スクリーンショット）— **vms ログイン済みでもデザイナーは未認証のまま
  （注入 v2 でも効果なし）**。真の根本: @supabase/ssr の实际 cookie フォーマットが
  「`base64-` プレフィックス＋base64url(JSON)」（cookieEncoding 既定）で、長い場合は
  `key.0` / `key.1` … の **chunk 分割**（MAX 3180字・combineChunks 順で連結）。
  旧パーサーは prefix を処理せず chunk も見ず、ローカルテストでは自作フォーマットで
  通ってしまっていたため実 cookie で一度も拾えていなかった。
  修正 v3（vms/server/middleware/designer.ts）: readSessionFromCookies を chunk 対応へ —
  名前を base＋`.N` に分解してグループ化→本体 cookie 优先（combineChunks 同順）で連結→
  `base64-` prefix 剥がし base64url decode→JSON（URL-encoded/生のフォールバックも維持）。
  hub designer-ui: setSession 失敗時に注入 access_token を直接役員トークンへ使う
  フォールバック追加（形不一致時の保険）。
  検証: local preview＋curl **実フォーマット**（single・chunk .0/.1） 注入1件 both 確認／
  本番も single format 注入1件・なし0。deploy: hub 10185168・vms c616d3d7。
  実環境（vms ログイン→designer 認証済み）はユーザー実クリックで最終確認。
- 2026-12-27: ユーザー依頼 — **メニューバーを vms と合わせて一体感を出す**（desiner 画面が
   「同じ場所で作業している」と感じられるように）。
   実装（vms/server/middleware/designer.ts）: 注入 nav を **layouts/default.vue の完全ミラー**へ —
   header（border-bottom・bg-white・padding 8px 16px）＋ title 左（14px semibold #1f2937）＋
   右グループ（flex-wrap・12px #4b5563）に nav links（ホーム/catalog/MAPPER/ENROLL＋
   **券面デザイナー＝active 表示**・semibold indigo-600 underline・main.css .nav-link 準拠・hover 対応は
   注入 <style> で再現）＋ **email span（truncate 14rem・セッションから）** ＋ **ログアウトボタン**
   （.btn 準拠: 枠#d1d5db・padding 8px 12px・14px・hover indigo）。未ログインは title のみ
   （vms の v-if user ミラー）。
   **logout ルート**: vms/server/api/logout.get.ts → /api/logout — リクエスト cookie の
   auth-token/sb- 系名前をすべて Max-Age=0 で失効（HttpOnly 含む・chunk 名もリクエストに同梱）→
   /login へ 302。nav ボタン href="/api/logout"。
   **Nitro の落とし穴**: server/<name>.get.ts（api 外）はルート登録されず app 側 404→auth
   リダイレクト（meta refresh html）に落ちた。**server/api/<name>.get.ts なら /api/<name> として
   登録される**（既存 catalog 等と同じ規約）→ logout も api 配下へ移動。
   検証: local＋本番 curl — cookie ありで nav ミラー（active リンク・email・logout ボタン）／
   cookie なしで title のみ／/api/logout は 302＋Set-Cookie 失効。deploy: vms a1919e94。
- 2026-12-27: ユーザー報告 — **designer からログアウト→/login→ログインすると URL に `/?code=…`
  が見える（code が見えない設計のはず）**。確認結果: サーバ側 callback（/api/auth-callback が
  code→セッション cookie 化してクリーンな / へ）の設計自体は維持・正しく、迷走は Supabase が
  redirect_to を Site URL（ルート）へフォールバックする経路で **callback を経由せずルートに
  ?code= 付き着地**するケース。vms アプリ側に迷走 code の cleaned 処理が無く URL に残っていた。
  対策（vms/app/plugins/01-clean-auth-url.ts・ssr:false）: 起動時 URL 検査 —
  ?code= あり → **/api/auth-callback へ丸投げ**（サーバ exchange＋クリーンリダイレクトを再利用・
  client exchange は verifier 依存で不安定なため）、hash/query に access_token/refresh_token
  → supabase-js 保存済みのため URL 除去（replaceState）。
  検証: 本番で `/?code=teststray123` 着地 → plugin が callback 転送 → 交換失敗時経路で
  `/login?error=auth-failed` 到達＝**コード見えず**確認（実コード時は exchange 成功→クリーン /）。
  deploy: vms 9f2770e3。
- 2026-12-27: ユーザー報告2回目 — **client plugin 後も `/?code=…` が残る**（designer→/login→login で再発）。
  client plugin（hydration 後実行）は旧バンドル缓存・hydration 前の着地では効かない。
  **サーバー側インターセプト**を追加（vms/server/middleware/strip-auth-code.ts）:
  /api/ 以外の GET で ?code= があれば **/api/auth-callback?code=… へ 302**（JS・缓存に依存せず遮断。
  以降はサーバ exchange＋クリーンリダイレクトの既存経路）。
  検証: 本番 hop1 `/?code=…`→302 callback／hop2 callback→302 /login?error=auth-failed（最終 URL に code なし）／
  通常 / は 200 影響なし。実コード時は exchange 成功→クリーン /。deploy: vms 39abb7f0。
- 2026-12-27: ユーザー実クリックによる最終確認 — **「vms ログイン→designer 認証引き継ぎ」と
  「nav 表示」が両方とも動作することを確認**。同一オリジン配信＋セッション注入 v3
  （chunk 対応）・nav ミラー注入の各エントリで「ユーザー実クリックで最終確認」と
  残っていた確認項目はここで Resolve。認証引き継ぎの経路（HttpOnly cookie →
  サーバー抽出 → window.__SB_SESSION 注入 → designer setSession）は実環境でも成立。
- 2026-12-27: **P3 残作業 実装＋本番デプロイ** — イベント毎の券面デザイン選択（§4.3）。
  mapping（名簿「設定」タブ）に `print_design` 行を追加（sheets.ts 読/書＋MAPPER に
  ドロップダウン「券面デザイン」）し、checkin/enroll は designId を解決して designs
  タブのデザイン JSON（readDesigns cache 経由）を print_job へ `design` として同梱。
  未設定・非発見・読取失敗は RUNNER 既定へフォールバック（欠損で印刷全体を落とさない・§4.2）。
  検証: hub tsc＋MAPPER inline JS 構文 OK／ローカル dev の読み取りパス回帰なし／
  本番 /mapper にドロップダウン＋ラベル確認。**deploy: hub Version b981eef1**。
  本番 API の認証 smoke はローカルトークンで不可（本番 HUB_TOKEN は Cloudflare 側）のため、
  デザイン選択→保存→設定タブ書き込みはユーザー実クリックで最終確認。印刷物への反映は
  P4（RUNNER 描画器）実装まで保留（job への同梱は済）。
- 2026-12-27: ユーザー報告 — **MAPPER 画面（vms）にデザイン選択ドロップダウンが出ない**
  （保存は成功し設定シートに print_design 行は作成済・空値）。原因: vms メニューの MAPPER は
  hub の /mapper とは**独立実装の Nuxt ページ**（vms/app/pages/mapper.vue・保存は
  /api/mapping プロキシ経由）で、P3 のドロップダウンは hub 側 mapper-ui.ts のみに追加
  していたため vms 画面に未反映だった。**修正**: vms mapper.vue にも「券面デザイン」
  ドロップダウンを追加（Mapping.printDesign 型・designs 一覧を /api/designs プロキシから
  取得・イベント読込で復元・保存で送信・空＝RUNNER 既定）。
  検証: build OK・.output の server/client 両バンドルにラベルマーカー存在／本番 /mapper
  未認証 302→/login・root 200。**deploy: vms Version efe4691c**。
  教訓: **hub の *-ui.ts 改修は vms の独立ページには反映されない**。両画面が対象の機能は
  両側の実装＋デプロイが必要（vms は callHub が body を透過するため API 側は変更不要）。
- 2026-12-27: ユーザー報告 — **MAPPER で「券面デザイン」が「未設定」のみ（デザインは作成済み）**。
  真の原因: vms の `/api/designs`（designs.get.ts）が **proxyHub 一本**（呼び出し側の
  Authorization を透過・designer 同一オリジン用の設計）だったため、vms 自身のページ
  （mapper.vue の $fetch・cookie 認証で Authorization ヘッダーなし）のリクエストは
  hub で 401 → 一覧が空 → ドロップダウンに「未設定」のみ。一方 catalog/headers/mapping は
  requireOfficer＋callHub（server token 注入）で動作済みのため保存は成功していた。
  **修正（二重モード化）**: Authorization あり（designer）→ proxyHub 透過（hub が per-user 認可）／
  なし（vms ページ）→ requireOfficer 後 callHub（headers/mapping と同じ流儀）。
  あわせて mapper.vue のデザイン取得失敗を**画面表示**化（黙って握りつぶしていたため
  「未設定のみ」に見え調査できなかった）。検証: build OK・本番 未認証 401／偽 token 401／root 200。
  deploy: vms Version acadeb99。実環境（作成済みデザインが MAPPER に並ぶ）はユーザー実クリックで最終確認。
- 2026-12-27: ユーザー実クリックによる最終確認 — **MAPPER の「券面デザイン」ドロップダウンで
  デザイン選択ができたことを確認**（前エントリの proxyHub 二重モード化修正・Version acadeb99 で解消）。
  以上で P3（イベント毎の券面デザイン選択＋配送）は実装・デプロイ・実環境確認まで完了。
  残りは P4（RUNNER 描画器: デザイン JSON＋fields → プリンタ命令列）以降。
- 2026-12-27: **P4 RUNNER 描画器 実装**（runner/src/renderer.mjs・純JS・OS非依存・§2 レイヤ②）。
  デザイン JSON＋fields → LabelJob（命令列＋券面寸法）。幾何は DESIGNER プレビューのミラー
  （fontSizeMm／rowHeightMm＝fs*1.5+1／applyFormat＝日時風のみ／wMode＝fit・mm・roll／align／
  graphics＝line・box 既定厚 0.4mm／extents＋MARGIN_MM=2）。未知 field は空欄・幅超過は
  ellipsis 切り詰め（§4.2: 用紙長さはデザイン側で凍結）。命令列はデザイン mm 空間のまま出力し、
  テープ軸写像規則（portrait: x=テープ幅・y=送紙／landscape: x=送紙・y=テープ幅）を
  orientation が保持 → mm→printer 単位換算と Brother PDL への写像は P5 実機校正に委ねる。
  printDesign 未設定＝**DEFAULT_DESIGN**（RUNNER 既定・§4.2 の例に倣い: よみがな large+bold／
  カテゴリ／受付番号（prefix 受付）／到着時刻 hh:mm）。renderLabel は design 非供給時も
  既定へフォールバック（呼び出し側の ?? と二重にならない）。
  バックエンド接口 print(fields)→**print(label)**（LabelJob）化・mock は命令列要約＋
  **ASCII 概観**（1 マス≈2mm・表示幅 CJK=2 で整列）を出力して検証（§7 P4「mock 出力で検証」）。
  runner.mjs 接続（processQueue・/test・/reprint・enqueue ログにデザイン名）。
  検証: **npm test 11/11 pass**（幾何・format・切り詰め・graphics・landscape・flow 縦積み・
  DEFAULT・ASCII）＋mock 実測（既定 62×50mm cut あり／枠線デザインで角丸 box＋区切り線描画）。
  既知の注意点: Node 22.22.1 では `node --test test/`（ディレクトリ形式）が MODULE_NOT_FOUND →
  npm test は glob 形式（`node --test test/*.test.mjs`）。
- 2026-12-28: **hub/vms UI 統一リファクタリング完了**（ユーザー不在・実機なし・本番直接デプロイ可・
  hub UI ページは凍結温存の方針で実施）。hub から UI 配信最后一个（券面デザイナー）を vms ネイティブ
  へ移し、vms を唯一の UI ホストに・hub を API 専用に complete。
  ① 基盤（commit 2f23ee9）: 共有トースト（useToast・hub と同じ視覚言語・自動消去 success 4s/error 7s）で
     状態メッセージを統一し、インライン saveMsg の「永続＋レイアウト押し下げ」問題を解消。hub プロキシ
     全ルートを requireOfficer＋callHub（server token）単一パターンへ統一し、designer 同一オリジン埋込用の
     proxyHub レガシー（designer.ts middleware の HTML/nav/セッション注入・ledger/catalog プロキシ）を撤去。
     ナビ＋トップページを vms 統一（デザイナー導線を nav・index 両方へ）。
  ② デザイナー移植（commit b06df1b・vms/app/pages/designer.vue・1290 行・自己完結）: hub designer-ui.ts
     全機能ミラー（キャンバス プレビュー・drag 配置・重なり透過選択・undo/redo・サイズ折叠＋sizeBtnRow 規約・
     グラフィック・テスト印刷・orientation・幾何ヘルパー）。認証は auth.global.ts 担保（ページ内認証 UI 不在・
     __SB_SESSION 注入不要）。vms build クリーン・tsc exit 0。
     **deploy: vms Version fcee33c4**（vms.hinogakuenpta.org custom domain → vms worker・hub は workers.dev の
     API のまま＝Cloudflare routing は vms 向きを維持）。
  検証: 未認証 /designer は 302→/login・/ は 200（auth ゲート正常）。キャンバスの drag/重なり/undo/テスト印刷は
     認証付きブラウザでの実クリック検証が必要（local 不可・ユーザー復帰後に最終確認）。hub/src/designer-ui.ts は
     フォールバックとして温存（vms ネイティブが主経路になったため、安定稼働後に削除を別途検討）。
- 2026-12-28: **メニュー整理（ユーザー依頼・A+B+C）完了**。イベント前の設定と当日使用を分離して
  わかりやすくする。① ナビを「準備／当日」にグループ化（.nav-group-label・準備=catalog・MAPPER・
  デザイナー／当日=ENROLL）。② トップページを「イベントの準備」「当日のオペレーション」の2セクション化
  （hinotike スキャン・RUNNER 印刷の案内メモ付）。③ イベント毎コンソール: open イベント毎に
  マッピング設定 ✓/✗・デザイン選択 ✓/✗ を catalog×mapping から表示し、イベント別リンク
  （MAPPER で設定／デザイナー／当日登録）で接続。MAPPER/ENROLL に ?event=<code> 事前選択＋自動読込を追加
  （コンソールから直接そのイベントの操作画面へ）。commit daf99b8（A+B）＋3af7dc8（C）。
  **deploy: vms Version 50be3220**。検証: build クリーン・本番 / 200・/designer 未認証 302→/login。
  コンソール描画・?event= 事前選択は認証付きブラウザでの実クリック確認が必要（local 認証不可・ユーザー確認待ち）。
- 2026-12-28/29: **受付画面（ENROLL 进化）完了**。ユーザー要件「ENROLL 拡張: 既存者を探して印刷＋
  新規登録＋探し方の工夫＋スマホ入力への配慮＋選択肢のバランス」を実装。**2 タブの受付コンソール**に:
  - **探して印刷**: 受付番号・氏名・所属で既存参加者を特定し印刷。typeahead 検索（debounce 300ms・打つ負担
    最小）＋カテゴリ絞り込みチップ（MAPPER「絞り込み列」filterColumns の distinct 値・多すぎ対策）＋
    印刷済みバッジ（DO 冪等キャッシュ #seen）＋結果はタップで印刷（checkin: 番号照合→二重防止→受付ログ→印刷キュー）。
  - **新規登録**: 既存 ENROLL フロー（動的管理フォーム→自動採番→名簿行追加→印刷キュー）を保全。
  hub: mapping に filterColumns＋`/api/event/:id/categories`（絞り込み候補）＋`/api/event/:id/printed`
  （印刷済み番号・DO /seen-list 追加）＋search 強化（表示列に番号/キー/絞り込み列を追加）＋enroll の claim 追加。
  vms: プロキシ4本（search/checkin/categories/printed・requireOfficer+callHub）＋MAPPER「絞り込み列」UI＋
  nav/トップの ENROLL→「受付」。commit 046b2c0。**deploy: hub Version ddac034e・vms Version ab657734**。
  検証: hub tsc クリーン・vms build クリーン・本番 / 200・/enroll 未認証 302→/login。
  受付画面の検索・印刷・カテゴリチップ・印刷済みバッジは認証付きブラウザでの実クリック確認が必要（local 認証不可・ユーザー確認待ち）。
