# 文書索引

機能の挙動と受入条件は `requirements/`、サービス間・実装層の契約は `implementation/`、開発・検証・リリースの手順は `development/` で管理する。作業の進め方、参照権限、完了判定は [AGENTS.md](../AGENTS.md) に従う。

## 変更対象から探す

### 機能と要求

| 知りたいこと | 最初に読む正本 |
| --- | --- |
| 操作権限、試合の入力・確定・出力 | [基本要求](requirements/base.md)（認証・権限、OCR 取り込み、CSV/TSV 仕様）、[ドメイン規約](domain-rule.md)（用語、不変条件、状態遷移） |
| 開催の検索と次試合の記録 | [開催一覧・詳細](requirements/held-event-detail.md)（画面と記録導線）、[試合メモ](requirements/match-note.md)（本文、編集競合、一覧表示） |
| 戦績比較と直近の振り返り | [戦績比較](requirements/series-comparison.md)（共通スコープと指標）、[見込み順位との差](requirements/series-expected-rank-gap.md)、[オーナー別比較](requirements/series-owner-comparison.md)、[順位の見通し](requirements/series-rank-outlook.md)、[振り返りと行動仮説](requirements/series-review-playbook.md) |
| プレーヤー別の強みと実績 | [プレーヤーレーダー](requirements/series-player-radar.md)（成績6軸の採点）、[実績達成管理](requirements/player-achievements.md)（実績リスト、初達成、7軸目の配点） |
| 分析結果の計算・公開・更新 | [分析バッチ](requirements/series-analysis-batch.md)（ジョブ、成果物、再計算、互換性） |
| 可用性・性能・縮退時の挙動 | [システム要求](requirements/system-design.md)（非機能要件）、[アーキテクチャ規約](architecture.md)（責務、依存方向、資源境界） |

> **検討中の草案**: [勝ち筋マップ](requirements/series-win-path.md#10-未決事項) は採否と範囲が未確定である。現行の指標定義には [戦績比較](requirements/series-comparison.md) を使う。

### 実装・検証・運用

| 変更対象 | 正本と実装の入口 |
| --- | --- |
| 画面・文言・Web | 横断的な導線・操作・視覚階層・レビュー観点は [UI 規約](ui-rule.md)。層構成・取得状態・フォーム・モーションは [Web 実装規約](implementation/web.md) から `apps/web/src/` へ進む |
| API・永続化 | HTTP 契約・認証・ユースケースは [API 規約](implementation/api.md)。永続化・排他・移行は [DB 利用規約](implementation/database.md)。共有 DB 側の変更時は [事前手順](../AGENTS.md#作業境界) に従う |
| OCR・非同期処理 | 受付から再試行までの契約は [OCR ジョブ契約](implementation/ocr-job.md)。プロセス境界・資源割当・分析公開は [Worker 規約](implementation/worker.md) から `apps/processing-worker/` へ進む |
| テスト・CI | 検証対象の選定は [テスト・品質規約](development/test-policy.md)、実行単位は [必須ゲート](development/workflow.md#change-gates)。スイート境界・並列性・カバレッジ・CI 成果物の変更時は [テスト実行設計](development/test-architecture.md) を読む |
| 起動・コマンド・Git | ローカル環境・E2E・Git 運用は [開発作業規約](development/workflow.md)。コマンドとオプションの現在値は `package.json`・ビルド設定・スクリプトを正とする |
| リリース・復旧 | 変更分類・候補の来歴・配備・復旧検証は [CI・リリース規約](development/release.md)。共有 DB と利用側の切替順は [DB 移行・配備](implementation/database.md#migration--deployment)、本番操作の承認は [公開運用規約](ops/README.md) に従う |
| 教訓・インシデント | 通常の変更では該当する [教訓カード](post-mortem/lessons.md) を確認する。インシデント分析・対策の再評価は [ポストモーテム公開方針](post-mortem/README.md) と [postmortem skill](../.agents/skills/postmortem/SKILL.md) を使う |

**補助ツールの文書**:
- データ初期投入: [実績の初期投入](tools/initial-achievement-import.md)
- OCR 評価・監査: [Rust OCR evaluator](../scripts/tools/cmd/ocr-rust-evaluator/README.md)、[OCR evaluation audit](../scripts/tools/cmd/ocr-evaluation-audit/README.md)
- 資源診断・CI 集計: [cgroup memory probe](../scripts/tools/cmd/cgroup-memory-probe/README.md)、[Linux memory snapshot](../scripts/tools/linux-memory-snapshot.md)、[CI tool](../scripts/tools/cmd/ci-tool/README.md)

## 正本の役割

複数領域にまたがる契約は、変更対象の判断を所有する節から確認する。

| 横断契約 | 責務の分担 |
| --- | --- |
| 認証・認可 | ロール別権限は [基本要求](requirements/base.md#33-操作権限) を起点に、[試合メモ編集](requirements/match-note.md#4-authorization--provenance--concurrency)・[分析管理](requirements/series-analysis-batch.md#6-api--web--admin)・[レーダー管理](requirements/series-player-radar.md#運用担当管理者の操作) で個別条件を定める。リクエスト検証は [API](implementation/api.md#error--auth)、画面の権限状態は [Web](implementation/web.md#server-state) が担う |
| Discord 通知 | 利用者向けの挙動は [通知設定](requirements/base.md#34-discord通知設定) と [分析完了通知](requirements/series-analysis-batch.md#分析完了通知) が定める。設定操作は [API](implementation/api.md#transaction--job-wake)、保存・取消順序は [DB](implementation/database.md#notifications)、送出は [Worker](implementation/worker.md#notifications) が担い、共有 wire と排他は `momo-db` の `docs/discord-notifications.md` に従う |
| 旧 ID と現行 ID | 保存形式とスキーマ検査は [DB 利用規約](implementation/database.md#identifiers-and-decoding)、起動時判定は [API 規約](implementation/api.md#bootstrap--http-execution)、互換性の検証範囲は [テスト実行設計](development/test-architecture.md#api--worker-の実行境界) が扱う |
| 分析成果物と世代切替 | 互換性と切戻し条件は [分析バッチ](requirements/series-analysis-batch.md#8-compatibility--release--rollback)、排他と不変性は [DB](implementation/database.md#locks-and-transactions)、検証と公開は [Worker](implementation/worker.md#analysis-publication-and-release-control)、読み取り境界は [API](implementation/api.md#wire-boundary)、配備後の昇格は [CI・リリース規約](development/release.md#analysis-promotion-and-backfill) が扱う |
| 固定4人の順序と表示 | 色と並び順の意味は [色・面・境界](ui-rule.md#色面境界) と [4人の共通結果台帳](ui-rule.md#4人の共通結果台帳)、実装部品の対応は [Web 実装入口](implementation/web.md#implementation-entry-points) にある |

## 正本と証拠

- **スキーマと互換性**: [版付き JSON Schema](schemas/) が OCR 入力と分析成果物の構造・上限を定め、[publication contract](schemas/series-analysis-publication-contract-v2.json) が分析の公開世代と検証契約を対応づける。保存済みの旧版と現行 reader の対応範囲は [分析の互換性要件](requirements/series-analysis-batch.md#8-compatibility--release--rollback) に従う。
- **共有フィクスチャとテスト**: [共有 fixture](schemas/fixtures/) は複数言語の実装を同一データで検証するために用いる。テスト・スナップショット・レポートの位置づけは [証拠モデルと正本](development/test-policy.md#証拠モデルと正本) に従う。
- **コードとの役割分担**: 型・設定値・コマンド・lint 規則の現在値はコードと設定ファイルを正とする（HTTP 契約は Tapir が所有し、OpenAPI と Web 型はそこから生成する）。文書には設計意図、機械検査が及ばない業務上の意味、実装への入口を記載する。

## 文書の増減と保守

- **単一所有と分割**: 条件と例外はその判断を所有する1つの文書に集約し、他文書からは該当節へリンクする。読者や作業単位が独立しており参照負担を減らせる場合にのみファイルを分割する。ツール固有の手順は実装と同じディレクトリに置き、隣接 README を置けない場合は `docs/tools/` に配置する。
- **移行中の契約**: 移行期間中のみ有効な契約には撤去条件を明記する。本番データと全利用側の切替完了を確認したうえで移行手順を撤去し、恒久的に必要な不変条件や検査だけを残す（[DB の移行契約](implementation/database.md#transitional-contracts)）。
- **公開境界と教訓の整理**: 公開可否と `private/` の参照条件は [作業境界](../AGENTS.md#作業境界) に従い、継続的な計画・調査履歴・個別障害記録は `private/` に置く。教訓カードを追加する前に既存の実装や専門規約で防げないか確認し、恒久的な対策は担当規約へ、設計・検証時に思い出すべき確認点だけを [教訓カード](post-mortem/lessons.md) へ残す。
- **エージェント向け指示の設計**: `AGENTS.md` は横断的な判断原則と権限境界、専門規約は各領域の契約、skill は特定作業の適用条件・成果物・参照先を担う。全文読了や固定手順の強制は、権限・データ保全・互換性など明確な根拠がある箇所に限定する。規約や skill の改訂時は、参照範囲・承認境界・完了判定への影響を確認する（参考: [AGENTS と skills の見直し指針](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra)、[モデル別プロンプト設計ガイド](https://developers.openai.com/api/docs/guides/latest-model#prompting-best-practices)）。
