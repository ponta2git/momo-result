# Web 実装規約

`apps/web` の層構成と状態所有、CSS・Tailwind、主要な実装入口、サーバー状態管理、React の更新優先度、ライフサイクルとモーション、フォーム・API クライアント、コード生成の実装契約を定める。体験方針・情報設計・視覚階層・操作文法・文言は [UI 規約](../ui-rule.md)、HTTP wire 契約は [API 規約](api.md#wire-境界と-http-契約)、分析の画面状態は [分析バッチ要求](../requirements/series-analysis-batch.md#web-state)、テスト選定と実行境界は [テスト・品質規約](../development/test-policy.md#web-evidence-catalog) および [テスト実行設計](../development/test-architecture.md#web-の実行境界) を参照する。

## 層構成と状態所有

- **一方向の依存関係**: `apps/web/src` の依存方向は `app → features → shared` とし、`shared` 内も業務別モジュール（`matches`・`heldEvents`・`masters`・`navigation` 等）から基盤モジュールへの一方向とする。import 規則（feature 間参照の禁止、基盤間参照、生成コード・Base UI・TanStack Query・Motion の入口制限など）は `apps/web/oxlint.config.ts` で機械検査する（本節が設計意図の正本であり、lint 設定変更だけで層の責務を変更した扱いにしない）。

| `shared` 基盤 | 所有する責務 |
| --- | --- |
| `lib` | 業務非依存の値変換、局所的な React / ブラウザユーティリティ |
| `domain` | 業務語彙、識別子、基準順序、純粋な計算・変換 |
| `api` | HTTP 通信、wire デコード、`queryKey` / キャッシュ制御、冪等キー |
| `ui` | 汎用 UI 構造、キーボード／アクセシビリティ制御、操作面の表示補間 |

  ※ 業務知識を持つ共通部品は業務別モジュール（結果台帳は `shared/matches`、開催選択接続は `shared/heldEvents`、分析専用図表は `features/seriesComparison`）に置き、`shared` 配置を汎用部品化の理由にしない。
- **feature 内の役割分担**: 規模にかかわらず「入口（処理の組み立て）」「純粋な model（正規化・遷移判定・保存可否・表示変換）」「owner（URL・通信・時刻・状態寿命の管理）」「UI（readonly の表示値と意味のある操作コールバックのみを受け取る描画層）」に分ける。小規模機能では同一ファイル内の名前付き関数で分けてよく、値を詰め直すだけの中継 builder 層は置かない。子コンポーネントには必要な値と操作のみを渡し、Query result・mutation オブジェクト・内部 ref・成果物全体をそのまま渡さない。
- **状態境界と URL の役割**: 一緒に整合性を保つ入力・確認状態は単一の owner で一括更新し、独立した通信や表示資源まで1つの owner に集めない。戦績比較では「認証済みアカウントが別端末や戻る操作で確定条件（作品・シーズン・マップ・表示節・指標）を復元・共有すること」を目的に URL を確定選択の正本とし、要求中・確認済み・表示中の条件を区別する（公開共有は目的とせず、見通しの試算入力など一時状態の全遷移は URL に載せない）。

## CSS と Tailwind

Web 本番とデザインプレビューは同一のビルド済み CSS（入口は `apps/web/src/styles/index.css`、適用順は `theme → base → components → utilities`）を使用する。画面配置は Tailwind の utility で記述し、複数画面で意味と状態を共有する表現は React 部品または共通レシピ（複合操作面のみ既存の `momo-*` クラス）に集約する。CSS Modules や要素単位の BEM 命名は併用しない。

- **スタイルファイルの分担**: 配色の実値は `styles/palette.css`、意味トークン（色・文字・幅・影・重なり順）は `styles/theme.css`、要素とフォーカスの既定値は `styles/base.css`、安全領域付きポップアップや状態別の面描画は `styles/components/`、複合文字 utility や低画面高向けバリアントは `styles/utilities.css` に置く。
- **クラス指定と動的値**: 色や影は `bg-surface`・`border-tone-danger-border`・`shadow-dialog` 等のテーマ生成クラスで指定し、状態分岐は完全なクラス名文字列で列挙する。値から動的に系列色を選ぶ SVG には `@theme static` の CSS 変数を使い、実行時計測幅や図表座標のみコンポーネントの `style` または CSS 変数で渡す。

## 実装の入口

[UI 規約](../ui-rule.md) の役割呼称から現在の実装へ進む対応表である（網羅的な登録簿ではなく、名称の現在値はコードを正とする。改名・移動時は本表と参照箇所を併せて更新する）。

| UI 規約の役割 | 実装の入口 |
| --- | --- |
| ページ枠・コンテンツ面と幅用途（`readable / default / analysis / workspace`） | `PageFrame`、`PageContentSurface`（内余白なしは `padding="none"`）、`styles/theme.css` の `--container-*`、ルート別設定は `routePagePresentation` |
| 共通の読み幅制限（readable measure） | `readableTextWidthClass`（`--container-readable`） |
| 文字色・ウェイト・共通文字レシピ（`primary` / `compactPrimary` / `fieldText`） | `styles/theme.css` の `--color-text-*`（例: `text-text-primary`）・`--font-weight-*`、`shared/ui/typography.ts` |
| フィールド枠・境界レシピ・状態トーン・小型標章（バッジ） | `shared/ui/forms/Field.tsx`・`<fieldset>`、`controlPresentation`、`--color-tone-*-border` / `surface`、`shared/ui/status/badgeRecipes.ts` |
| ブラウザ title・主ナビ現在地・ナビ下 sticky 位置 | `app/router.tsx` の `handle`（`RouteHandle` の `title` / `navArea`）、`--sticky-below-nav`（`--global-nav-height` 連動） |
| 選択・開閉・スライダー・IME 判定・確認ダイアログ | `SelectControl` / `SelectField`、`Disclosure`（`Collapsible.tsx`）、`Slider`（いずれも Base UI 基盤）、`isImeComposing`（`shared/lib/ime.ts`）、`AlertDialog` |
| ラベル／値リスト・データ表・操作並列配置・実行パネル・前後移動 | `FactList`、`DataTable` / `TableScrollArea`、`ContentWithActions`、`taskActionPanelClass`、`AdjacentNavigation` |
| 4人順序標識・ホバー反応・トースト共通ホスト・Motion 構成 | `PlayOrderMark` / `MemberSequenceLabel`、`useSurfaceFeedback`、`ToastHost`（`AppShell.tsx` 配置）、同期 `LazyMotion` + `domMin` + `strict` + `m` + `MotionConfig` |
| 開催からの記録初期値・共通 QueryClient／完了確認・認可・テスト基盤 | `fillRecordSetup` / `useRecordContext`（`shared/heldEvents/recordContext.ts`）、`queryClient` / `completionCheck.ts`、`shared/auth`、`src/test/factories/` / `resetMswStores` |

## サーバー状態とキャッシュ

- **キャッシュ境界のカプセル化**: サーバー状態は TanStack Query で一元管理し、取得・保存アダプタは用途別のデータ・状態・操作関数のみを公開する（QueryClient や `queryKey` を業務ロジックや UI へ漏らさない）。キャッシュには元のサーバー応答を保持し、並び替えや表示変換は `select` または純粋関数で行う（現クエリの値か前スコープの placeholder かは observer 状態から判定する）。
- **`queryKey` とデータ形状・404 の区別**: `queryKey` はキャッシュ内の実行時データ形状（raw 応答か ViewModel か等）まで区別する。確定した対象不存在（業務上の `404 / NOT_FOUND`）を再取得中も維持する読み取りは別キーの read-result として扱い、通信エラーや一般的な HTTP 404 と混同しない。更新後は詳細・一覧・選択肢の両キーを整合させ、確定した追加・修正・削除や不存在を後続の再取得失敗で巻き戻さない。
- **元画像の取得と先読み**: OCR 確認の元画像（Blob）と取得状態も TanStack Query で管理し（一覧と本体は別キー、本体は主体・画面スコープ・下書き・画像世代で区別）、Object URL は画面側で生成・解放する。先読みは初回表示または画像選択に続く有限の直列処理（画面内で同時1件、保持上限は [基本要求](../requirements/base.md#53-画像の保存) の最大3枚・計 9MiB）とし、失敗時の自動再試行や回線復帰再開は行わず、確定・削除成功時はキャッシュ更新より先に画像寿命を閉じる。
- **認可状態の同期と失権処理**: 本人情報は `auth` クエリを正本とし、管理機能の表示・取得・送信前検査を `shared/auth` に集約する。管理 API の 401/403 は1回の本人情報再確認へ合流させ（自動再試行や POST の自動再送はしない）、再確認中・一時失敗中は未保存入力と進行中操作の owner を保ったまま保護情報の表示・通信を停止する。失権確定時は対象外の管理クエリをキャンセルしてキャッシュ・パネル・入力を破棄し（`admin` のみ喪失ならアカウント・通知、`operator` も喪失なら分析管理・レーダーも対象）、引き続き許可される共有参照や試合入力の一時保存は維持する。
- **自動再取得の禁止と完了確認の例外**: 初回表示、更新後のキャッシュ整合、成果物失効（410）時の1回限りの回復、および利用者の明示更新／再試行のみを取得起点とし、定期タイマー・フォーカス復帰・タブ表示・回線再接続での自動再取得は共通 `QueryClient` で無効化する。唯一の例外として、利用者が開始し受付確定した処理を画面が待機表示している間（開催詳細・下書き画面の OCR 処理中、試合詳細の集計待ち、レーダー基準の作成・復元待機）のみ、`completionCheck.ts` の間隔と時間上限に従って完了を自動確認する（非表示タブでは停止し、エラー・失権・上限到達時は明示操作での再開に委ねる）。
- **分析射影の更新と `match-context` 失効**: 分析成果物本体が不変でも、マスタ名変更時は表示名を含む応答を、試合修正・削除時は `match-context` を更新する。手動更新時は `status` で世代を確定してから必要なリソースのみを取得する。`match-context` の 404・410・リビジョン不一致が判明した場合は成功済みキャッシュを即座に無効化して選択表示と全指標の強調を外し、一時的な通信失敗と区別する（[分析バッチ要求](../requirements/series-analysis-batch.md#web-state)）。

## React の更新優先度

入力値・選択 intent・フォーカスは即時反映し、`useDeferredValue` は追従を遅らせてよい検証表示・一覧・図表にのみ適用する（送信時のバリデーションとリクエスト生成は最新値から同期的に行う）。表示バンドルを遅延させる際はデータ・スコープ・ビューの組を一体で保ち、要求中の条件を古い図表の見出しへ混ぜない。Server data を別ストアへ複製せず、複数の独立領域が同一の編集状態を共有する場合のみ画面寿命のストアと用途別セレクタを使う。

| 対象操作 | 更新境界の設計 |
| --- | --- |
| 試合・開催一覧の条件変更 | 選択 intent は即時反映、一覧描画は遅延追従し、旧対象への誤操作を制限する |
| 戦績比較のビュー・スコープ切替 | 整合した表示バンドルの遅延と図表のメモ化で、選択操作と重い描画を分離する |
| 試合結果の入力ワークスペース | 数値文字列の保持、遅延バリデーション、セル単位の射影で未完成入力を保ち不要な再描画を抑える（未読み取り値は `0` ではなく空文字で初期化） |
| マスタ作成 | Action と局所的な楽観行表示を用い、成功応答を確定キャッシュへ反映してから再取得する（失敗時は入力を残す） |
| 保存・削除・OCR 開始・権限／通知変更・再計算・出力 | Action / mutation の pending とサーバー確定結果のみで進め、副作用や競合結果を先取りしない |
| 設定管理の訪問済みタブ | 許可が継続する範囲で `keepMounted` により入力と DOM を保持する |

## クライアントライフサイクル・Suspense・Motion

| 関心事 | 単一の所有者（owner） |
| --- | --- |
| サーバーデータ・キャッシュ・再取得 | TanStack Query |
| 楽観的表示 | React `useOptimistic` または TanStack Query キャッシュ更新の **いずれか一方のみ**（二重管理禁止、クライアント発行の安定 ID で引き継ぐ） |
| 処理中（pending）状態 | 処理を開始した Action・Transition・mutation |
| 通知の発火単位とインライン表示の継続 | 操作を所有する feature（表示先の選定は [UI 規約](../ui-rule.md#取得状態とフィードバック)） |
| トーストの描画・読み上げ・表示寿命 | `shared/ui` と `app` 配置の共通 `ToastHost`（ルート境界から分離し同期準備、実行結果 ID で重複排除） |
| URL パス・クエリ・履歴遷移 | React Router |
| ダイアログ・折りたたみ・セレクトの開閉とフォーカス | Base UI およびそれを包む `shared/ui` 部品 |
| DOM / SVG の視覚補間と退場スナップショット | Motion for React（アプリケーション状態の進行条件には使わない） |

- **表示準備・操作制限・通知の分離**: 未準備コード／データの置換（Suspense）、誤操作・二重送信を防ぐ操作制限、1操作に対する待機通知は独立した境界として設計し、複数クエリを1つのグローバル pending に潰さない。Suspense 境界は維持すべき外枠（ダイアログ枠、タブバー、ツールバー、ページ面）の内側に置き、フォールバックと完成内容を Motion でクロスフェードしたり同じ部品を二重マウントしたりしない。
- **Motion の制約**: アプリ単一プロバイダの同期 `LazyMotion`（`domMin` + `strict` + `m`）と `MotionConfig`（`prefers-reduced-motion` 連動）を標準とし、有限アニメーションに CSS transition やタイマーを混ぜない（時間不定の Spinner / Skeleton ループのみ CSS 可。gesture / layout 機能の導入は別途アーキテクチャ判断とバンドル計測を要する）。操作面のホバーは `useSurfaceFeedback` がネイティブ pointer イベントから内部ホバー量のみを Motion で補間し、押下・フォーカスは CSS で即時描画する。Motion は末端の視覚部品のみが import し、アニメーション完了コールバックに状態遷移やフォーカス移動を依存させない。退場（exit）保持は共通ダイアログとトーストの非対話スナップショットに限定する。

## フォーム・API クライアント・入力保護

- **入力の寿命と離脱保護**: リクエスト変換時はルート・初期値・内部状態の識別子（`matchDraftId` 等）を欠落させず保持する。入力の所有単位は「認証主体 × 作業対象」で区切り（ロールは含めない）、未完成の数値文字列も一時保存スキーマで保持する。初回編集可能スナップショットで初期化した後は再取得で上書きせず、OCR の世代変更時は再確認を案内する。設定画面へ移動する前は一時保存の成功を確認し、画面離脱後に遅延完了した読み取り・ダウンロード・遷移副作用は無効化する。
- **Web での再計算禁止**: 分析集計・意味順ソート・閾値生成・統計フォールバックは Worker 成果物を正とし、Web での計算は [レーダー閾値編集の仮プレビュー](../requirements/series-player-radar.md#閾値の手入力と自動プレビュー) と [順位見通しの仮定試算](../requirements/series-rank-outlook.md#12-採用する計算方法) に限定する。
- **OCR ヒントと送信再試行**: OCR 開始時は設定・画像・作品ヒントをスナップショット固定する（別名統合は API、既定 CPU 名補完は Worker が担い、Web は既存 OCR 結果からのフォーム復元時の名前解決のみを持つ）。通信失敗時の再試行では日時・下書き ID・アップロード済み画像 ID・`Idempotency-Key` を同一 intent で引き継ぎ、応答消失を未受付と推測して下書き取消や再作成を行わない。
- **共通 API クライアント**: API 型は `shared/api` の用途別ファサードを介し、認証情報・CSRF・Problem Details・`Idempotency-Key`（同一ペイロードの再試行はキー再利用、変更時は新規キー発行）を共通クライアントで一元処理する。

## ビルドとコード生成

- Tapir 由来の OpenAPI から型定義、リソース別の遅延読込レジストリ、CSP 環境下で動作する事前コンパイル済みバリデータを一括生成し、利用側のある生成物のみを Git 追跡する。
- ビルド検査スクリプト（build checker）の成功は本番 CSS への動的識別子の残存証明であり、実際の描画確認とは区別する（[テスト・品質規約](../development/test-policy.md#ui-conformance)）。スクリプト配置は [アーキテクチャ規約](../architecture.md#スクリプトとツールの境界) に従う。
