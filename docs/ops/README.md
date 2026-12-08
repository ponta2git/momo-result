# 公開運用規約

公開リポジトリに記載できる本番操作の承認境界と、関連正本の分担を定める。

公開範囲と `private/` の参照条件は [AGENTS.md](../../AGENTS.md#作業境界) に従う。詳細な本番手順、プロバイダ管理画面の操作、攻撃対策、実測値、kill switch は `private/ops/` で管理する。通常リリース・分析世代の昇格・ロールバックの運用正本は `private/ops/runbook.md` とし、`private/ops/production-deploy.md` は初回構築時の履歴記録としてのみ参照する。

## 承認境界

- 本番環境の変更、プロバイダ設定の反映、課金・クォータ・DNS・WAF・Machine の変更操作にはユーザーの明示承認を要する。同一の対象・範囲に対する実行依頼や既存の承認は、その範囲内の後続工程にも有効とする。
- 調査、差分作成、隔離されたローカル検証は依頼範囲内で自律的に進める。未承認の本番操作、または対象・手順を確認できない本番操作のみを保留し、準備済みの差分・対象・影響範囲・検証結果を提示して承認を求める。なお、`private/` の参照許可は本番変更の承認を含まない。
- `master` へのリリース PR のマージは、本番配備を開始する操作として承認対象に含める。
- 本番配備およびロールバックには、CI で記録されたコミット・設定・不変な成果物 ID と照合済みの候補のみを使用する。
- 共有 DB の非互換な切替・切戻しは [DB 移行・配備](../implementation/database.md#migration--deployment) と [移行中の契約](../implementation/database.md#transitional-contracts) に従い、全 writer の停止と整合する DB・アプリケーションの組を承認時に確認する。

## 正本の分担

- 配備やランタイムに必要な非機密設定、正確なワークフロー入力・タイムアウト・成果物名は `fly.toml` と CI 設定を正とする。非公開の `runbook.md` は人間の判断順序、承認条件、成功確認、失敗時の状態確認を定める。
- リリース候補の選定・ゲート・配備・公開履歴は [CI・リリース規約](../development/release.md)、ブランチとマージ方式は [Git 運用](../development/workflow.md#git) を正本とする。
- DB スキーマ・マイグレーションの所有権と変更前手順は [AGENTS.md](../../AGENTS.md#作業境界) および [DB 利用規約](../implementation/database.md#ownership) に従う。
- ヘルスチェック、機能応答、資源・性能の観測点の分離は [CI・リリース規約](../development/release.md#ci-classification-and-evidence) に従う。
