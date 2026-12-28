# CueLoop

CueLoop は、プロアクティブエージェントからの確認依頼を集約し、人間の判断と短い指示を受けて作業を再開するための Human-in-the-Loop（HITL）ワークフロー基盤です。Cloudflare Workers、D1、KV、Cloudflare Access で動作します。

外部システムからの情報取得や成果物の更新は、エージェント側が既存の権限で行います。CueLoop は、案件ごとの確定方針・制約・静観ルールを保存する二次記憶、根拠や変更範囲の検証、人間の判断記録、排他受領と実行証跡の管理を担当します。

現在は Phase 0（P0-A〜P0-D）の実機検証を終え、Phase 1 の実務検証へ移行する段階です。UI は最小構成の HTML/CSS/JS で提供しており、実データでの運用を経てから刷新する計画です。

## 主な仕組み

1つの Cloudflare Worker に2つのカスタムドメインを割り当て、人間向けの画面とエージェント向けの MCP エンドポイントを分離します。

| 役割 | ホスト例 | 認証と責務 |
|---|---|---|
| 人間向け UI・API | `cueloop.example.test` | Cloudflare Access による JWT 検証が必須。判断待ち・PC確認・作業中・結果・静観の一覧表示と回答確定（`/api/human/*`） |
| エージェント向け MCP | `cueloop-mcp.example.test` | OAuth 2.1（PKCE・DCR・KV）と静的 Bearer（`cl_pat_` プレフィックス）を併用。10個の MCP ツールと MCP Events を提供 |

### 二次記憶と決定論的ガード
`Work` には、人間が確定した状態とエージェント別の作業メモを分けて保存します。未解決カード（`pending` / `deferred_to_pc`）の重複登録、静観中または別経路完了済み案件への再掲、根拠や非変更範囲が空のカード、古い版に基づくリクエストはサーバー側で拒否します。

### 排他受領と完了報告
実行を伴う判断である `proceed` と `execute: true` の `steer` だけを未受領キューに入れます。エージェントは `ack_decision` で5分間のリースを取得し、完了時に `applied_in_place`・`prepared_safe_artifact`・`unapplied`・`failed`・`unknown` のいずれかを証跡付きで報告します。リース期限切れの案件は `needs_reconciliation` に隔離し、外部照合を行う `reconcile_execution` なしでは再実行できません。

### Pull 正本と MCP Events
未処理の判断は D1 に永続化し、`list_pending_decisions` による取得を正本とします。あわせて `decision.created` イベントの Webhook 配送に対応しています。配送時は Standard Webhooks 形式の HMAC 署名を付与し、購読開始時の challenge 検証と Outbox による再送を行います。

### 判定モデルアダプター（既定オフ）
[src/models.ts](src/models.ts) に、Workers AI の Clef 2 と Vertex AI の Gemini Decision 2 を扱う共通アダプターを実装しています。Vertex AI 側は Cloudflare Workers Federated Credentials による鍵レス接続に対応しています。通常のカード処理では既定で起動せず、実データ向けのマスキング規則と評価設計を整えてから有効化する方針です。

## ドキュメントと構成

初回は設計書とスキルに目を通し、配備や復旧の手順は必要なときに各ファイルを参照してください。

| パス | 内容 |
|---|---|
| [docs/cueloop-v1-design.md](docs/cueloop-v1-design.md) | コア設計書 v1.5（5プリミティブ・状態遷移・D1競合制御・MCP 契約） |
| [docs/phase1-roadmap.md](docs/phase1-roadmap.md) | Phase 1〜2 の方針（UI デザインシステム・バックアップ・CI/CD・コスト上限） |
| [skills/cueloop/SKILL.md](skills/cueloop/SKILL.md) | 外部ツール非依存のエージェント向け汎用スキル |
| [docs/runbook.md](docs/runbook.md) | 誤デプロイ・D1 復元・端末紛失・トークン漏洩時の復旧手順 |
| [docs/p0-c-d-verification.md](docs/p0-c-d-verification.md) | MCP Events 自動起動と判定モデル比較の実機検証記録 |
| [docs/phase1-readiness.md](docs/phase1-readiness.md) | 実機 CPU 最適化・プラグイン一本化・常設購読の自動更新記録 |
| [migrations/](migrations) | D1 マイグレーション 5本（番号順に適用） |
| [wrangler.example.jsonc](wrangler.example.jsonc) | Cloudflare Workers の設定例（Wrangler 4.175.0 固定） |

## ローカルでの起動と検証

macOS、Node.js 26.15.0、pnpm 12.31.0 で動作確認しています。ローカル検証では実アカウント、Access、OAuth、外部 API キーを使いません。

mise をシェルで有効にしてから実行します。初回は `mise.toml` の内容を確認し、必要に応じて `mise trust` を実行してください。

1. 依存関係をロックファイルから復元し、型検査・マイグレーション検査・全テストを実行します。

```sh
mise install
pnpm install --frozen-lockfile
pnpm run check
pnpm run check:migrations
pnpm test
```

2. ローカル開発サーバーを起動します。

```sh
pnpm run dev
```

3. ターミナルに表示されるループバック URL をブラウザで開き、同じターミナルの Human PIN を入力します。架空の説明会カードが1件登録されています。
4. エージェントからの接続先は同じ URL の `/mcp` です。`Authorization: Bearer <alpha PAT>` をヘッダーに付けて呼び出します。

PIN と PAT は起動ごとにランダム生成します。ターミナルの出力は公開しないでください。データはプロセス内の一時 D1 に保存されるため、Ctrl+C で停止すると消えます。ローカル用の起動コードは [test/local.ts](test/local.ts) と [test/support.ts](test/support.ts) にあります。

### 往復の基本手順

1. `ensure_work` で安定した案件キー（`dedup_key` または `external_ref`）を指定し、`get_work_context` で確定状態を取得します。
2. `create_cue` で根拠・変更範囲・非変更範囲を添えてカードを登録します。既存カードの更新には現行の `revision` を指定する `revise_cue` を使います。入力例は [test/demo.ts](test/demo.ts)、厳密なスキーマは [src/core/guards.ts](src/core/guards.ts) にあります。
3. UI から回答を確定します。`POST /api/human/submit_decision` は同一 Origin・JSON・人間認証を要求し、エージェントの PAT では確定できません。
4. `list_pending_decisions` で未受領の判断を取得し、`effective_confirmed_state_version` を渡して `ack_decision` で受領します。
5. 作業後に `report_execution` で結果と証跡を報告します。リース期限切れで隔離された件は、外部の状態を確認したうえで `reconcile_execution` を呼びます。

コアの書き込み操作はすべて `idempotency_key` が必須です。同一リクエストの再送時だけ同じキーを再利用してください。DB 内のリース・失効時刻は Unix ミリ秒、MCP Events の `refreshBefore` は ISO 8601 で扱います。

## Cloudflare Workers への配備

固有ドメイン、D1 と KV の ID、Access 設定、GCP プロジェクト情報はリポジトリに書かず、Git 管理外のローカル設定ファイルに分離します。

1. [wrangler.example.jsonc](wrangler.example.jsonc) を `wrangler.local.jsonc` にコピーし、`env.dev` の各プレースホルダーを環境に合わせて置き換えます。
2. `compatibility_flags` の `nodejs_compat` と `fetch_redirect_error`、`workers_dev: false`、`preview_urls: false` を維持します。`federated_credentials` は環境間で継承されないため、使用する環境ブロックに明記してください。
3. D1 マイグレーション 5本を番号順に適用し、`users` と `auth_identities` に本人確認済みの `issuer` と `subject` を登録します。メールアドレスのみでの自動登録は行いません。
4. UI ホスト全域と MCP ホストの `/oauth/authorize` に Cloudflare Access を設定し、`ACCESS_ISSUER`・`UI_AUD`・`AUTHORIZE_AUD`・`OAUTH_REDIRECTS` を指定します。開発用 PIN は両ホスト未設定のループバック環境でのみ有効にできます。
5. MCP Events を使う場合は、32バイト乱数の Base64 文字列を Workers Secret の `HOOK_KEY` に登録し、管理者が確認した配信先ホスト1件を `HOOK_HOST` に設定します。既存の `HOOK_KEY` を上書きすると保存済みの購読情報を復号できなくなるため、鍵を変更したら再購読が必要です。
6. `pnpm exec wrangler deploy --dry-run -c wrangler.local.jsonc --env dev` でバインディングと互換フラグを確認してから配備します。定期処理は5分間隔の Cron で期限切れリースの隔離と Outbox 配送を実行します。

配備時のコスト対策として、公開 `/oauth/register` への WAF レート制限と、Workers・D1 の利用量アラート設定を推奨しています。詳細は [docs/phase1-roadmap.md](docs/phase1-roadmap.md) にまとめています。

## CI と公開リポジトリの管理

[GitHub Actions CI](.github/workflows/ci.yml) は push とプルリクエストごとに次の4項目を実行します。自動デプロイは行いません。

| コマンド | 検証内容 |
|---|---|
| `pnpm run check:public` | Git インデックス上の全追跡ファイルから、ローカル専用設定・既知の機密トークン形式・未許可ドメインの混入を検出 |
| `pnpm run check:migrations` | 空のインメモリ SQLite に全マイグレーションを適用し、外部キー制約の整合性を検証 |
| `pnpm run check` | TypeScript の型検査を実行 |
| `pnpm test` | SQLite 単体テストと Miniflare（Workers D1 binding）結合テスト、Events・モデル・仮 UI・CPU の各テストを実行 |

公開リポジトリに push する前に、変更をステージした状態でリポジトリ直下から `pnpm run check:public` を実行してください。差分に個人情報が含まれていないことも目視で確認します。

## テストと固定入力ベンチマーク

| 対象 | 検証範囲と前提 |
|---|---|
| [test/cpu.test.ts](test/cpu.test.ts) | 起動後の workerd 子プロセスの累積 CPU 時間を `ps` で計測する参考値。実機の単独リクエスト計測は [docs/phase1-readiness.md](docs/phase1-readiness.md) に記載 |
| [test/events.test.ts](test/events.test.ts) | テスト専用の `HOOK_TRANSPORT` でローカル受信サーバーへ配送し、AES-GCM 暗号化・鍵ローテーション・リダイレクト拒否・`410`/`413`/`503` の分岐を検証 |
| [test/models.test.ts](test/models.test.ts) | モックの AI・GCP とマスク済み架空入力で、非ブロッキング実行とエラー記録を検証 |
| [src/benchmark.ts](src/benchmark.ts) | 架空の3例だけで Clef 2 と Gemini Decision 2 を比較する臨時エントリ。通常運用は `src/index.ts` を使用し、テスト用テーブル定義は [test/bench-jobs.sql.txt](test/bench-jobs.sql.txt) に配置 |
