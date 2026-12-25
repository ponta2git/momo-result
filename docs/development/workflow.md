# 開発作業規約

ローカル環境の準備・起動、E2E スイート、検証コマンド、変更別の必須ゲート、並列実行と分担、Git 運用を定める。ツールのバージョン、スクリプト、CI ジョブの現在値は `mise.toml`・各 `package.json`・ビルド設定・CI ワークフローを正とする。

検証対象の選定基準は [テスト・品質規約](test-policy.md)、テストの実行設計は [テスト実行設計](test-architecture.md)、DB 操作は [DB 利用規約](../implementation/database.md)、CI 分類・リリース候補・配備・ロールバックは [CI・リリース規約](release.md)、作業判断と完了原則は [AGENTS.md](../../AGENTS.md) を参照する。

## 環境と前提

- **機密情報の分離**: ローカルの secret は Git 管理外の `.env` 等で、本番・CI の secret は各 secret store で管理し、必要な変数名のみを `.env.example` に記載する。Worker コンテナには Worker が使用する secret だけを渡す。
- **隔離テストのマイグレーション解決**: 隔離テストの既定マイグレーション元は、共通リゾルバ（`scripts/ci/resolve-momo-db-migrations.sh`）が `.momo-db-ref` に固定された `momo-db` コミットから解決する（checkout の `HEAD` と異なってよい）。特定リビジョンの検証やスキーマ実験で `MOMO_DB_MIGRATIONS_DIR` を明示指定した場合は、その前提を報告で区別する。
- **固定 http4s パッチの準備**: API は `.http4s-ref` に固定した http4s フォークを使用する。ローカルでのビルド・テスト前にリポジトリルートで `scripts/ci/build-http4s-patch.sh` を実行し、`~/.ivy2/local` への publish と `_deps/http4s-patch` への版記録を行う（`apps/api/build.sbt` はこの記録または `MOMO_HTTP4S_PATCHED_VERSION` を参照し、未準備や不一致時は upstream へフォールバックせず即座に失敗する。`.http4s-ref` 更新時は再実行して sbt サーバーを再起動する）。
- **テスト環境の分離と初期化**: 結合テスト・E2E テストは日常開発用の DB やバケットと分離する。Web / runtime E2E の新規 DB 初期化は `web-e2e` プロファイルで現行の分析公開契約を投入する（マイグレーションのみのベースラインや本番の世代昇格手順とは区別する）。
- **ローカル検証の自律実行**: 隔離と接続先を確認できるローカル検証は、失敗修正や影響範囲の再実行まで個別承認なしで進める。任意の外部ターゲットや本番プロバイダへ接続するコマンドはこの対象外とし、実行前に接続先と副作用を確認する。

## Node.js の依存管理と配布物

Node.js と pnpm は `mise.toml` で共通管理する。ルート・`apps/web`・`apps/edge` はそれぞれの `pnpm-workspace.yaml` と `pnpm-lock.yaml` で依存を管理する。pnpm の更新時は3つの `packageManager` とロックファイルを揃える。ルートの `pnpm run scripts:check` が指定版の一致と統合用スクリプトを検査する。

- 全体を準備するにはルートで `pnpm run install:all` を実行する。単体作業では対象ディレクトリで `pnpm install --frozen-lockfile` を実行する。パッケージの追加・更新も対象ディレクトリで行う。
- Web と Edge は互いの実装・設定・開発ツールを参照しない。`pnpm web:build` は Web の静的ファイルを、`pnpm edge:build` は Worker と配信設定を生成する。`pnpm edge:check` は Edge をビルドし、固定の静的ファイルで単体検査を行う。
- Edge の型検査は `pnpm --dir apps/edge typecheck` で実行する。毎回 Wrangler がランタイムとバインディングの型を `.wrangler/` に生成し、Worker 本体と Node.js スクリプトを別々に検査する。初回や設定変更後にエディタ用の型だけを準備する場合は `pnpm --dir apps/edge types:generate` を使う。生成物はコミットや配布の対象外とする。
- `pnpm build:all` は両方をビルドして `dist/web-edge` に統合する。ビルド済みの両成果物がある場合は `pnpm build:distribution` で組み立てのみ行える。いずれも開始時に前回の配布物を無効化し、入力の欠落やファイルの衝突があれば生成を中止する。`pnpm test:distribution` で統合した配布物を起動し、静的ファイルと API の転送を検証する。

## ローカル起動

- **API + Web の起動**: ルートの `pnpm dev` で API と Web を起動する。依存 DB の起動とマイグレーション適用には対象 `momo-db` checkout（[DB 利用規約](../implementation/database.md#所有権と-checkout-の特定)）のスクリプトを使用する。
- **Processing Worker の分離起動**: `pnpm dev` は Worker を起動しない。Worker のプロセス隔離は Linux ランタイムを前提とするため、macOS でも `apps/processing-worker/Dockerfile`（build context はルート）からビルドした専用コンテナに専用 env ファイルと明示的なメモリ / cgroup 設定を渡して実行する。
- **起床通知（wake）の有無**: ローカルで即時通知を通す場合は API と Worker に同一の `WORKER_WAKE_TOKEN`（32文字以上）を設定し、Worker の `WORKER_WAKE_HOSTS` にコンテナから到達可能な API 内部リスナー（`WORKER_WAKE_BIND_HOST` / `WORKER_WAKE_PORT` で調整可）を指定する。API と Web のみで動作確認する場合は起床通知とリリース照合を未設定のまま起動でき、マイグレーション直後から試合・マスタの編集が可能となる（分析成果物の読み取りには対応スキーマと検証契約を要する）。
- **ローカルデータ消失時の初動**: ローカルボリュームのデータが消えたように見える場合は書き込みやボリューム削除を直ちに止め、マウント先と PostgreSQL のメジャーバージョンを確認する（データディレクトリは同一メジャーバージョンにのみマウントする）。

## E2E スイート

全スイートで Node.js、Web の依存関係、Playwright ブラウザを使用する。システム・回復 E2E はルートと Edge の依存関係も必要とする。システム・回復 E2E では Docker、ホストの `jq` と `.momo-db-ref` に対応する `momo-db` のマイグレーションを使用する（CI では `_deps/momo-db/drizzle`）。結果通知は Worker と実 DB を通し、Discord の投稿先だけをローカルのテスト用サーバーに置き換える。システム E2E は毎回新規の隔離環境を構築し、終了・失敗・中断時に自身が作成した DB とランタイムのみを回収する。各スイートの保証範囲は [テスト実行設計](test-architecture.md#web-の実行境界) を参照する。

| スイート | コマンド | 検証対象 | 事前指定する成果物・イメージ |
| --- | --- | --- | --- |
| UI E2E | `pnpm web:e2e:ui` | ビルド済み Web と制御した HTTP 応答によるブラウザ操作 | なし |
| メモリ制限下の混合 E2E | `pnpm e2e --memory` | 専用の隔離環境で画像送受信・分析・出力の同時処理と再実行、Runtime のメモリ上限と上限到達の有無 | システム E2E と同じ |
| システム E2E | `pnpm e2e` | 実 Runtime / Worker を通す保存・OCR・分析・通知・権限と記録操作の回復 | `MOMO_E2E_EDGE_DIR`（Web edge）、`MOMO_E2E_RUNTIME_IMAGE`（Runtime 本番イメージ）、`MOMO_E2E_WORKER_IMAGE`（Worker 本番イメージ）、`MOMO_E2E_SESSION_FIXTURE_DIR`（対応セッションフィクスチャ） |
| 回復 E2E | `pnpm e2e:recovery` | 制御 Worker による OCR 回復と、ブラウザ非経由の通知結合契約 | `MOMO_E2E_EDGE_DIR`、`MOMO_E2E_RUNTIME_IMAGE`、`MOMO_E2E_CONTROLLED_WORKER_IMAGE`（Worker `e2e-test` ターゲット）、`MOMO_E2E_SESSION_FIXTURE_DIR` |

- **ローカル成果物の準備**: `pnpm e2e:prepare` が現在の作業ツリーから Web edge 成果物・各イメージ・セッションフィクスチャ（ルート `Dockerfile` の `e2e-session-fixture` ターゲット）を CI と同一ターゲットでビルドし、環境変数を `target/e2e/prepared.env` に出力する（BuildKit の内容キャッシュを利用し、コミット SHA での再利用やビルド未済時の sbt フォールバックは行わない）。ランナーは開始時に不変なイメージ ID とセッションフィクスチャの対応を検証し、不一致時は資源作成前に失敗する。
- **Playwright MCP による手動実確認**: `pnpm e2e --hold`（制御 Worker は `pnpm e2e:recovery --hold`）で隔離環境を保持し、出力された接続先とセッションフィクスチャを用いて確認する（メタデータ・Cookie・CSRF・env ファイルはローカルに留め、確認完了後にランナーを中断して資源を回収する）。

## 検証コマンド

日常の品質検証はルート `package.json` のスクリプト（`web:*`・`api:*`・`analysis:format:check`・`analysis:lint`・`analysis:test`・`actionlint`・`test:policy`・`public:safety:check`）および `apps/web/package.json`、`apps/api/build.sbt` のエイリアスを入口とする。

- **本番操作コマンドとの区別**: `pnpm analysis:maintain` は `master` の本番分析ワークフローを起動して世代昇格や backfill を適用し得る本番操作であり、品質検証コマンドとは明確に区別する（[公開運用規約](../ops/README.md)、[CI・リリース規約](release.md#分析世代の昇格と-backfill)）。
- **ルートスクリプト外の検証**: Go モジュールを変更した場合は対象の `apps/runtime` または `scripts/tools` で `go test ./... && go vet ./...` を実行する。
- **コマンド定義の正本**: 引数や lint 設定の現在値は各マニフェスト・ビルド設定・`scripts/ci/`・`scripts/e2e/` を正とする。文書と実装が乖離した場合は既存の実行入口に合わせて修正し、乖離解消のためだけの別名コマンドは追加しない。

## 変更別の必須ゲート

検証結果が示す意味を次の4役割で区別する。必要な検証のみを選び、分類を埋めるためだけのチェックは追加しない。

| 役割 | ブロッキング | 判定対象 |
| --- | --- | --- |
| Product-value evidence | Yes | 利用者が得る結果、データ保全、利用者へ影響する共通契約 |
| Pipeline-integrity evidence | Yes | コンパイル、生成物の鮮度、スキーマ・依存整合、成果物の来歴、ワークフロー自体の成立 |
| Diagnostic report | No | 全体カバレッジ、フレーク記録、待ち時間、長期推移（欠測や閾値超過をブロッキング成否と混同しない） |
| Manual review | Yes（選択時） | 視覚階層、余白の関係、文章の自然さなど自動判定が不適切な項目（エージェントのブラウザ実確認を含み、本番操作の人間承認とは区別する） |

- **lint と静的検査の方針**: ブロッキング検査は「守る正本・検出する違反・失敗時の対処」を特定できるものに限る。lint の個別規則と理由は各設定ファイルを正とし、以下の採用目的を維持する。
  - **API**（`apps/api/.scalafix.conf`、`build.sbt`）: ブロッキング・同期処理を避けて IO ランタイムへ委ね、異種型の比較を `strictEquality` で防ぎ（`==` 全面禁止のノイズを避ける）、import 順の差分揺れを抑える。
  - **Worker**（`apps/processing-worker/Cargo.toml`）: クレート可視性を守る規則を優先し、矛盾し得る restriction 群の一括有効化を避け、曖昧さ・未検査アクセス・隠れた制御フロー・診断情報喪失を防ぐ規則を選ぶ。
  - **Web**（`apps/web/oxlint.config.ts`）: [Web 実装規約の層構成](../implementation/web.md#層構成と状態所有) を機械検査する。
  - 独自チェッカースクリプトは構文解析ツールで表現できず利用者価値・パイプライン整合への影響が大きい場合に限り、正負フィクスチャで誤検出・未検出を管理して導入する。本番ビルドが未使用出力を削り実行時に識別子を動的構築する場合は、最終成果物での識別子残存を正規ビルドで検証し、必要なマニフェスト・フィクスチャをホストとコンテナの全ビルド入力に含める（[UI ビルドと描画整合](test-policy.md#ui-ビルドと描画整合)）。

| 変更対象 | 必須ゲート |
| --- | --- |
| Web 本番コード | format、lint、typecheck ＋ 選定した単体 / コンポーネントテスト |
| Web テストのみ | format、lint、typecheck ＋ 変更後の対象スイート（E2E / ランナー変更時はその実行境界も検証） |
| Web・API 間契約 | Web ゲート ＋ Tapir 由来 OpenAPI の生成・構造 lint・鮮度検査 ＋ Web 型生成・typecheck |
| Web ビルド・ランタイム | Web ゲート ＋ 本番ビルド |
| 主要 UI フロー（ログイン・試合記録・OCR・比較・出力） | Web ゲート ＋ 影響する利用者契約の Playwright |
| API エンドポイント・ユースケース・ドメイン・コーデック | `api:quality` ＋ 選定した単体 / 契約テスト |
| PostgreSQL リポジトリ・DB 前提 | API ゲート ＋ 変更経路の DB 品質検証 |
| OCR ジョブ・スケジューラ | API / Worker ゲート ＋ 変更経路の DB・プロセス契約検証 |
| R2 画像ストレージ | API / DB ゲート ＋ 変更経路の R2 品質・reconciler 検証 |
| Processing Worker 本番コード | format、Clippy、本番イメージビルド ＋ 選定したターゲット / feature テスト |
| 分析 algorithm version | Worker ゲート ＋ リリース DB / 制御プレーン互換性検証 |
| Worker DB・プロセス・資源隔離 | Worker ゲート ＋ 対象の制御プレーン・スケジューリング・イメージ smoke |
| ランタイム・配備設定 | `public:safety:check`、イメージビルド / スキャン ＋ 変更経路のランタイム・メモリ・停止・Playwright 検証 |
| Edge の実装・ビルド・テスト | `pnpm edge:check`。配信に影響する場合は実際の Web 出力で配布物を検証 |
| Node 開発・E2E ツール | ルートは `pnpm run scripts:check`、Web は format、lint、typecheck、`scripts:check`。変更した起動・サービス境界も検証 |
| Web・Edge の統合ビルド | `pnpm build:all` と `pnpm test:distribution`、統合済み候補のシステム・回復 E2E |
| Go ランタイム・開発・運用ツール | 対象モジュールの `go test` / `go vet`（CI スクリプト変更時は対応する `test-*.sh` も実行） |
| 文書・規約・skill のみ（docs only） | `git diff --check`、`pnpm public:safety:check` |

※ 変更分類は実態に合わせて選び、スクリプト・スキーマ・実行設定を伴う変更は該当する実行境界のゲートを加える。テストケースの採否は [テスト・品質規約](test-policy.md)、CI ジョブの実行単位は CI ワークフローを正とする。

### 完了前の確認と記録

- **再実行と結果の再利用**: 検証の終了・再実行条件は [AGENTS.md](../../AGENTS.md#検証と完了) に従う。過去の検証結果の再利用は、対象コード・スキーマ・設定・環境・観測経路が今回の判断に適合する場合に限る。完了前には最終差分が影響する基本操作・回復経路を通し、事後にコードが変わった場合は無効化された範囲を再実行する。
- **PR 非経由取り込みの特例**: 通常変更は PR を経由する（[#git-運用](#git-運用)）。ユーザーが PR を介さない `develop` への直接取り込みを明示指示した場合に限り、最新 `develop` とのマージ予定結果を隔離 checkout で作り、CI が担う必須ゲートと影響経路の検証をすべて手元で通す。
- **手動確認と件数の報告**: 手動確認を行った場合は「対象コミット（未コミット差分の有無）・確認スイートまたは操作・成否と未確認事項」を既存の報告先（PR・チケット・作業報告）に残す（イメージ ID は Runtime / Worker イメージを用いた確認時のみ記録し、記録専用の恒久台帳は増やさない）。テスト件数を報告する際は「追加・削除したケース数」と「実行した既存スイート総数」を区別する。

## 並列実行と作業分担

基本原則は [AGENTS.md](../../AGENTS.md#判断と並列作業) に従い、リポジトリ固有の制約を以下に定める。

- **検証とビルドの効率化**: 前提確認後は独立した検索・読み取り・ジョブを並列実行する。同一テスト集合の通常実行とカバレッジ実行は目的に合う方へ一本化し、有効なセットアップやビルド結果を再利用する（テスト内部の並列性は [テスト実行設計](test-architecture.md#テストの並列実行と隔離) を参照）。共有サービス・生成先・DB・CPU／メモリの競合と統合コストを考慮して並列度を決める。
- **subagent への委任**: 親の文脈は自動継承されない前提で、目的・担当範囲・制約・期待する成果物を明示して渡す。未決判断に依存する作業は判断確定後に進め、編集範囲の衝突を避け、主担当が差分と検証結果を確認して統合する。
- **計測の節度**: 待ち時間の計測は遅い工程の特定や改善効果の判定に必要な場合に限定する。数値予算や常設テレメトリを入れる前に不要な処理や依存を整理し、ローカルの個人テレメトリは収集しない。

## Git 運用

- **ブランチとコミット**: `develop` をデフォルトブランチとし、通常変更は `<type>/<short-description>` ブランチから `develop` への PR（squash merge）とする。コミットメッセージは `<type>: <概要>`（`type` は `feat / fix / refactor / test / docs / chore`）とし、変更理由とゲートを1単位で確認できる粒度に保つ。
- **リリース PR**: 本番反映する変更は短命な `release/YYYYMMDD-N` ブランチにまとめ、`master` へのリリース PR（merge commit のみ許可）を作成する。通常は選択した `develop` コミットから切り、必要に応じて `master` からの revert やリリース専用修正を含めてよい（`develop` 履歴外や部分選択も可。配備と GitHub Release 発行は [CI・リリース規約](release.md#runtime-と-worker-の配備) に従う）。
- **ブランチ保護と PR 記述**: 一人開発のため `develop`・`master` とも必須承認数は `0` とし、レビューの時期と深さを変更ごとに選べるようにする一方、PR 経由・`pr-ready` 通過・会話解決・owner によるマージを必須とする（検査規則の正本は `scripts/ci/check-pr-branch-policy.sh`）。PR 本文は [PR テンプレート](../../.github/pull_request_template.md) と [公開境界](../../AGENTS.md#作業境界) に従い、変更理由と結論を冒頭に述べ、検証範囲・重要判断・未確認事項を記載する。通常 PR の `## Release notes` は `N/A` とし、リリース PR では含まれる PR 一覧と利用者向け変更点を記載する。
- **Linear Issue 連携**: Issue を完了させる通常 PR は本文に `Fixes MOM-<番号>` を記載する（`develop` マージで `Ready for release` へ遷移）。`master` マージで `Done` へ遷移させるため、リリース PR の本文にも対象 Issue の `Fixes MOM-<番号>` を再掲する（コミットメッセージではなく PR 本文を根拠とし、複数 PR に分割された Issue は最後の対象 PR のマージ時にのみ付与する）。
