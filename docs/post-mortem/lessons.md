# 教訓カード（Postmortem Lessons）

過去の障害から得た見落としやすい確認観点を、設計や検証の選定時に点検するためのカード集である。恒久的な規約の配置とカードの保守基準は [文書索引](../README.md#文書の増減と保守)、公開範囲と個別記録の扱いは [ポストモーテム公開方針](README.md) に従う。

## 使い方

下表から今回の変更に関連するカードだけを選び、見落としがないか確認する。契約の詳細は各カードの参照先、検証の採否は [テスト・品質規約](../development/test-policy.md)、完了判定は [AGENTS.md](../../AGENTS.md#検証と完了) に従う。確認済みの結果は再利用し、変更や未解決事項に影響する箇所のみ再点検する。確認結果は通常の変更報告に統合し、判断根拠を示す必要がある場合のみカード番号を添える。

| 変更・判断の対象 | 参照カード |
| --- | --- |
| DB クエリ・トランザクション・接続方式 | [L1](#l1-db-を利用する-api-は実-postgresql-で検証する) |
| テスト経路・test double・検証条件（oracle）の選定 | [L2](#l2-不具合や変更対象の実行経路を直接通す)、[L5](#l5-test-double-と検証条件の形骸化を防ぐ) |
| Web キャッシュ・フォーム変換・React API | [L3](#l3-tanstack-query-のキャッシュ寿命とデータ形状を揃える)、[L4](#l4-フォーム変換で作業識別子や分岐条件を落とさない)、[L6](#l6-react-新-api-で既存の通信キャッシュ契約を壊さない) |
| 外部境界・モード分岐・意味論の文書化 | [L7](#l7-型やスキーマだけで伝わらない契約の意味を正本に残す) |
| 高負荷分析の読み取り・ジョブ状態・lease・資源上限 | [L8](#l8-高負荷分析は非同期分離資源上限性能観測を守る) |
| 分析アルゴリズム世代・リリース昇格・ロールバック | [L14](#l14-分析世代の昇格は定数更新だけで完了しない)（旧プロセスの排他は [L8](#l8-高負荷分析は非同期分離資源上限性能観測を守る) も参照） |
| CI・リリース来歴・外部サービスの wire 表現 | [L9](#l9-リリース来歴の外部-wire-表現を推測しない) |
| 本番 OS・ネイティブ依存・アダプタ差異・E2E 再試行 | [L10](#l10-開発ホストでの成功を本番ランタイムの証拠にしない) |
| 共有認証情報（credential）のローテーション | [L11](#l11-共有認証情報の更新は新規接続の確立まで確認する) |
| 動的に組み立てる CSS 識別子と本番ビルド成果物 | [L12](#l12-動的生成する識別子は本番ビルド成果物への残存を確認する) |
| `momo-db` のスキーマ・マイグレーション変更 | [L13](#l13-共有-db-の変更は所有リポジトリの手順確認から始める) |

## カード一覧

### L1 DB を利用する API は実 PostgreSQL で検証する

**該当条件**
- `apps/api` のリポジトリ、SQL クエリ、トランザクション、DB 前提条件を変更する。
- マイグレーション、テーブル・列・外部キー、初期データ、SQLSTATE、または pooler / proxy 経由の接続設定に関わる。

**確認事項**
- 接続先 DB に必要なマイグレーションが適用されているか。
- 変更した SQL・リポジトリ操作を実 PostgreSQL 上で実行したか。
- 同一トランザクション内で外部キー関連の行を作成・更新する場合、SQL の実行順序と保存後の関連行の値を結合テストで確認したか。
- pooler / proxy の起動パラメータやセッション状態の互換性を、直接接続ではなく該当経路を通した検証で確認したか。
- DB テストがスキップされた場合、その経路を「未検証」として区別しているか。

**参照先**
- [DB 利用規約: Contract Evidence](../implementation/database.md#contract-evidence)
- [テスト・品質規約: DB-backed API](../development/test-policy.md#db-backed-api)

### L2 不具合や変更対象の実行経路を直接通す

**該当条件**
- テストの追加・修正を行う、または実行すべきテスト範囲を判断する。
- 隣接層のテストで別層の挙動を代用検証しようとしている。
- ヘルスチェックや外形監視の観測地点、送信元、edge 経路を変更する。

**確認事項**
- 対象のエンドポイント、クエリ、UI 操作、ユースケース分岐そのものを実行したか。
- 隣接するテストの成功で代用せず、対象経路自体の結果で成否を判断したか。
- 外部依存の検証がスキップ・未実行の場合、未検証として報告しているか。
- 公開経路の検証では、セキュリティポリシーを維持したまま意図した経路を通る管理下の地点に観測点を置き、edge の拒否応答と公開経路の正常応答を区別しているか。

**参照先**
- [テスト・品質規約: 証拠モデルと正本](../development/test-policy.md#証拠モデルと正本)
- [CI・リリース規約: CI Classification and Evidence](../development/release.md#ci-classification-and-evidence)

### L3 TanStack Query のキャッシュ寿命とデータ形状を揃える

**該当条件**
- `apps/web` の `queryKey`、`queryFn`、API ラッパー、ViewModel 変換、エラー表示、更新後のキャッシュ整合を変更する。
- 同一のバックエンドリソースを複数画面・複数機能から参照する。

**確認事項**
- キャッシュ済みデータを保持した再取得エラー、認証待ち、無効化中のクエリを、致命的エラー（初期取得失敗）と区別して表示しているか。
- `queryKey` がリソース名だけでなく、キャッシュに格納する実行時データの形状（raw 応答か ViewModel か等）まで区別しているか。
- 更新成功後、選択中の値だけでなく一覧や選択肢のキャッシュも整合させているか。

**参照先**
- [Web 実装規約: Server State](../implementation/web.md#server-state)
- [テスト・品質規約: Query / API Error](../development/test-policy.md#query--api-error)

### L4 フォーム変換で作業識別子や分岐条件を落とさない

**該当条件**
- フォーム入力値から API リクエストへの変換、バリデーションスキーマ、送信ペイロードを変更する。
- 任意フィールドの有無によってエンドポイントやユースケースの動作モード・副作用が変わる。

**確認事項**
- 変更対象の操作そのものを実際の入力から送信まで通したか。
- URL パラメータ、初期値、内部状態に由来する作業識別子（`matchDraftId` 等）が、スキーマ検証・変換後のリクエスト本文に残っているか。
- モード切り替えを担う任意フィールドについて、各モードのペイロードと副作用を確認したか。

**参照先**
- [Web 実装規約: Form / React 19 / API Client](../implementation/web.md#form--react-19--api-client)
- [ドメイン規約: Draft / Match Confirmation Modes](../domain-rule.md#draft--match-confirmation-modes)
- [テスト・品質規約: Form / Interaction](../development/test-policy.md#form--interaction)

### L5 Test double と検証条件の形骸化を防ぐ

**該当条件**
- `*.test.ts(x)`、MSW ハンドラ、フィクスチャ、テストファクトリ、DOM モック、`vi.spyOn`、モジュールスコープの状態を変更する。
- アサーションが「要素が存在する」「例外を出さない」だけに留まりそうである。

**確認事項**
- 単なる存在確認や無停止確認ではなく、不具合を検出できる値・状態・リクエスト本文を検証しているか（存在や無停止自体が利用者契約である場合を除く）。
- モジュールスコープの状態、モック、ストレージ、タイマーの後片付けが共通セットアップまたはテストライフサイクルに集約されているか。
- `as unknown as` や場当たり的なインラインデータを量産せず、型契約を満たす共通ファクトリでフィクスチャを生成しているか。

**参照先**
- [テスト・品質規約: Test Foundation / Doubles](../development/test-policy.md#test-foundation--doubles)、[Coverage / Decision Coverage](../development/test-policy.md#coverage--decision-coverage)
- [Web 実装規約: Implementation Entry Points](../implementation/web.md#implementation-entry-points)

### L6 React 新 API で既存の通信・キャッシュ契約を壊さない

**該当条件**
- React 19 の API（Suspense、`use(promise)`、`useActionState`、`useFormStatus`、`useOptimistic`、`<Activity>` 等）を導入・変更する。
- TanStack Query、フォーム、ルーティング、状態管理の既存経路を置き換える可能性がある。

**確認事項**
- 新 API の採用自体が目的化しておらず、既存経路より複雑さや不具合要因を減らせるか。
- TanStack Query が担うキャッシュ、重複排除、再試行、認証・エラー正規化の契約を維持しているか。
- 送信中（pending）や楽観的更新の状態が API 制約と整合する境界で管理されているか。
- 採用・非採用が重要な設計判断にあたる場合、その理由を変更説明から追跡できるか。

**参照先**
- [Web 実装規約: Server State](../implementation/web.md#server-state)、[React Update Priority](../implementation/web.md#react-update-priority)
- [テスト・品質規約: Web Evidence Catalog](../development/test-policy.md#web-evidence-catalog)

### L7 型やスキーマだけで伝わらない契約の意味を正本に残す

**該当条件**
- エンドポイントの動作モード、分岐用の任意フィールド、ジョブ入力、OCR 対象画面種別、DB 状態遷移、外部境界の wire 値を追加・変更する。
- 生成された OpenAPI・JSON Schema・型定義だけで意味論を表現したつもりになっている。

**確認事項**
- 実装前に把握すべき業務上の意味や制約を、要求仕様・ドメイン規約・各実装規約のいずれかに明記したか。
- モード識別子の意味と副作用が、フィールドの有無だけでなく文章で定義されているか。
- 外部境界を変更した場合、派生生成物を更新し、変更した意味論をテストで観測できているか。
- 恒久的なルールを本カード集ではなく担当の専門規約に配置したか。

**参照先**
- [文書索引: 正本の役割](../README.md#正本の役割)
- [ドメイン規約](../domain-rule.md)、[API 規約](../implementation/api.md#wire-boundary)、[DB 利用規約](../implementation/database.md)、[OCR ジョブ契約](../implementation/ocr-job.md)

### L8 高負荷分析は非同期分離・資源上限・性能観測を守る

**該当条件**
- 集計、推薦、モデル計算、ドリルダウンなど、1画面の表示で複数の読み取り経路が動く。
- 高度な分析や派生指標を通常の表示経路へ追加・接続する。
- 非同期成果物、ジョブ状態、lease、資源上限、タイムアウトを変更する。

**確認事項**
- 読み取り API が保存済み成果物の取得のみを行い、分析計算が HTTP リクエストの外で実行されているか。
- 1作品の全スコープ・通常集計・振り返り・ドリルダウンの間で高負荷な中間計算を再利用しているか。
- 計算中や失敗時も完成済みの成果物のみを公開し、直前の成功成果物と現在の処理状態を表示できるか。
- 配備の重複や lease 失効後の旧プロセスによる DB 更新を fence で拒否でき、かつ Worker プロセスごとの同時実行数 1 を子プロセスの回収確認まで資源予算で守っているか。
- Worker 軽量化の裏返しとして、API での作品全体のデコードやブラウザへの巨大レスポンス転送など別プロセスへの負荷転嫁を起こしていないか。
- パイプライン成功・ヘルスチェック・機能応答・CPU/レイテンシ計測を別々の証拠として扱い、本番同等環境で性能未計測なら未検証として報告しているか。

**参照先**
- [戦績比較: Read / Failure Behavior](../requirements/series-comparison.md#7-read--failure-behavior)
- [分析バッチ: Correctness / Resource / OCR](../requirements/series-analysis-batch.md#7-correctness--resource--ocr)
- [振り返り: Detail / Artifact Boundary](../requirements/series-review-playbook.md#6-detail--artifact-boundary)
- [テスト・品質規約: Performance-sensitive Analytics](../development/test-policy.md#performance-sensitive-analytics)
- [DB 利用規約: Locks and Transactions](../implementation/database.md#locks-and-transactions)、[Worker 規約: Process Boundary](../implementation/worker.md#process-boundary)

### L9 リリース来歴の外部 wire 表現を推測しない

**該当条件**
- CI アクションやプロバイダ API の出力を、成果物 ID・ダイジェスト・来歴（provenance）・昇格条件へ取り込む。
- 生成側（producer）と検証側（consumer）を別ワークフローに分け、モックや手書きフィクスチャで来歴契約を検証する。

**確認事項**
- 外部の wire 値を境界で検証・正規化し、内部表現を一意に確定しているか。
- フィクスチャが推測の接頭辞や型仮定ではなく、実際の外部契約の型・形式を正確に表しているか。
- 生成側の正規化出力を検証側バリデータへ通す契約テストがあるか。
- 本番変更前の来歴解決が fail-closed で完走することを昇格条件に含めているか。
- ワークフローの部分再実行で生成試行と利用試行が異なる場合も、現在の試行番号から再計算せず記録済みの成果物 ID と生成元試行を保持しているか。
- リリース検証やヘルスチェックの変更時、通常配備・再実行・ロールバックの全経路で現行世代と旧対象世代の双方を確認したか。

**参照先**
- [CI・リリース規約: Release Candidate and Provenance](../development/release.md#release-candidate-and-provenance)
- [テスト・品質規約: External Service Evidence Catalog](../development/test-policy.md#external-service-evidence-catalog)

### L10 開発ホストでの成功を本番ランタイムの証拠にしない

**該当条件**
- `cfg(target_os)`、ネイティブライブラリ、コンテナ専用依存関係を変更する。
- 本番用の DB アダプタとローカル / E2E 用アダプタが同じユースケースに接続される。
- 再試行を伴う E2E テストが前回試行と同じ DB やフィクスチャ領域を共有する。

**確認事項**
- 本番と同じターゲット OS・ネイティブ依存関係の上で lint・ビルド・テストを通したか。
- ローカル用アダプタも本番と同じ DB 行・オブジェクトキー・状態遷移の不変条件を満たしているか。
- E2E の再試行時に前回試行のデータが残っていても、テスト固有の ID で対象リソースのみを操作・検証しているか。
- リリースゲートが失敗した際、場当たり的な回避ではなく検出された契約差分の解消と回帰テストで対応したか。

**参照先**
- [Worker 規約: OCR Capability](../implementation/worker.md#ocr-capability)
- [テスト・品質規約: Locator / E2E](../development/test-policy.md#locator--e2e)、[DB-backed API](../development/test-policy.md#db-backed-api)、[Analysis Capability / Worker Evidence Catalog](../development/test-policy.md#analysis-capability--worker-evidence-catalog)

### L11 共有認証情報の更新は新規接続の確立まで確認する

**該当条件**
- 複数のサービスや Worker が同一または連動する認証情報（credential）を使用する。
- プロバイダ側で認証情報を更新し、各利用側の secret store を個別に更新する。
- ローテーション前から維持されている既存接続によってヘルスチェックが一見正常に見え得る。

**確認事項**
- 更新前にすべての利用側サービス、secret store、読み書きロールを洗い出し、同一の保守単位にまとめたか。
- 各利用側が更新後の認証情報で新規接続を確立し、必要なピアがすべて稼働可能（ready）になったか。
- プロセス起動中であることや既存接続の継続ではなく、新認証情報での新規接続成功を証拠としたか。
- 更新後の再起動や接続張り直しに失敗した場合、リリースゲートが確実に停止するか。

**参照先**
- [CI・リリース規約: Credential Rotation](../development/release.md#credential-rotation)
- [テスト・品質規約: External Service Evidence Catalog](../development/test-policy.md#external-service-evidence-catalog)

### L12 動的生成する識別子は本番ビルド成果物への残存を確認する

**該当条件**
- 実行時の値から CSS トークン、カスタムプロパティ、ユーティリティクラス名を動的に組み立てる。
- ソース走査、tree-shaking、minify によって未使用出力を除去するビルドツールを使う。
- 変換前のスタイル定義、単体テスト、開発サーバー表示だけで本番ビルドの正常性を判断しようとしている。

**確認事項**
- 利用側が必要とする識別子が、変換後の本番ビルド成果物にすべて残っていることを直接確認したか。
- ビルド検査スクリプトを設ける場合、ローカルの正規ビルドとコンテナビルドの双方が同じ検査と入力を通っているか。
- ブラウザ検証を行う場合、厳密な色値や DOM 構造ではなく、定義された塗りの適用・系列の識別性・色以外の標識を検証条件にしているか。

**参照先**
- [テスト・品質規約: UI Conformance](../development/test-policy.md#ui-conformance)
- [開発作業規約: Change Gates](../development/workflow.md#change-gates)
- [Web 実装規約: Build / Test Tooling](../implementation/web.md#build--test-tooling)

### L13 共有 DB の変更は所有リポジトリの手順確認から始める

**該当条件**
- `momo-db` のスキーマ、マイグレーション、Drizzle 設定・スクリプト、または適用状態を変更する。
- `momo-result` や `summit` の変更に伴って共有 DB の変更を実装する。

**確認事項**
- 作業着手前に、対象 `momo-db` checkout の `docs/development.md` を全文読んだか。
- マイグレーションの適用状態を確認し、新規適用検証には既存データ保存用とは別の隔離 DB を使い、既存 DB のデータ保持も別途確認したか。
- 移行期間中の契約に該当する場合、撤去条件と新旧混在の禁止を [移行中の契約](../implementation/database.md#transitional-contracts) で確認したか。

**参照先**
- [AGENTS.md: momo-db の変更](../../AGENTS.md#作業境界)
- [DB 利用規約: Ownership](../implementation/database.md#ownership)

### L14 分析世代の昇格は定数更新だけで完了しない

**該当条件**
- 分析の algorithm version、artifact schema version、validation contract、release singleton、目標世代（desired version）の昇格を変更する。
- 分析のリリース検証やロールバック対象を変更する。

**確認事項**
- 定数や Worker イメージの更新だけでなく、対応する reader / worker の稼働登録、目標世代への昇格、待機ジョブの収束、非対応ジョブの保留をそれぞれ確認したか。
- 配備重複や lease 失効時の fence 拒否と計算枠管理について [L8](#l8-高負荷分析は非同期分離資源上限性能観測を守る) の条件を満たしているか。
- ロールバック時は表示上の世代名だけでなく、影響を受ける全実行経路を網羅した差分になっているか。

**参照先**
- [分析バッチ: Compatibility / Release / Rollback](../requirements/series-analysis-batch.md#8-compatibility--release--rollback)
- [DB 利用規約: Contract Evidence](../implementation/database.md#contract-evidence)
- [CI・リリース規約: Analysis Promotion and Backfill](../development/release.md#analysis-promotion-and-backfill)、[Recovery Verification](../development/release.md#recovery-verification)
