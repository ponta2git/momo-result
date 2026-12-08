# 実績の初期投入コマンド

実績リスト定義と提供 TSV の個人達成記録（移行根拠）を初期投入するための CLI 入口を定める。永続化・dry-run・冪等性の契約は [DB 利用規約](../implementation/database.md#実績の初期データ投入)、業務上の移行規則は [実績要求](../requirements/player-achievements.md#6-初期移行)、引数名と入力検査の現在値は実装（`momo.api.tools.InitialAchievementImport` / `InitialAchievementInput`）を正とする。

## 実行方法

`apps/api` ディレクトリで接続先を `DATABASE_URL` に指定して実行する。既定は書き込みを行わない dry-run であり、`--apply` を指定した場合のみ DB へ保存する。

```sh
sbt --server --batch "runMain momo.api.tools.InitialAchievementImport --manifest <manifest.json> --mapping <mapping.json> --tsv <source.tsv>"
```

隔離 DB での検証は通常のローカル作業として実行できるが、本番 DB への `--apply` 実行は [公開運用規約](../ops/README.md) の承認対象とする。

## 入力ファイル

| 引数 | 指定内容 |
| --- | --- |
| `--manifest` | `.momo-db-ref` が指す `momo-db` の `seeds/momotetsu2-achievements-v1.json`（項目の固定 ID・達成条件・星・備考を定義） |
| `--mapping` | 対象作品・東日本／西日本マップ・実行アカウント（有効な運用担当または管理者）の ID と、TSV の4列を既存メンバーへ対応づける JSON（`gameTitleId`、`eastMapId`、`westMapId`、`accountId`、および TSV 列順の4要素 `players: [{"column": "列名", "memberId": "既存ID"}]`） |
| `--tsv` | 個人の達成記号を含む実績リスト TSV（自動判定項目の記号は形式検証のみに使用し、手入力項目の「達成！」「達成？」は実績要求に従って取り込む） |
