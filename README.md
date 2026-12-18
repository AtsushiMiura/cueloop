# CueLoop

[設計書 v1.5](docs/cueloop-v1-design.md) の P0-A、P0-B、P0-C、P0-D のローカル検証用です。架空データで利用してください。

## 起動

macOS、Node.js 26.15、npm で確認しています。バージョンを固定した依存関係をロックファイルから復元します。

```sh
npm ci
npm run check
npm test
npm run dev
```

- ターミナルに表示されたループバック URL を開き、同じターミナルの Human PIN を入力します。架空の説明会カードが1件入っています。
- MCP の接続先は同じ URL の `/mcp` です。エージェントは `Authorization: Bearer <alpha PAT>` を使います。PIN と PAT は毎回ランダムに発行します。ターミナル出力を公開しないでください。
- 人間の判断を確定する `POST /api/human/submit_decision` には同一 Origin、JSON、`X-Human-Pin` が必要です。PAT を添えた要求は拒否します。ブラウザには PIN を永続保存しません。
- Ctrl+C で停止します。データはプロセス内の一時 D1 にあり、次回起動時には引き継ぎません。実アカウント、Access、OAuth、API キーは使いません。
- ローカル用の起動コードは [test/local.ts](test/local.ts) と [test/support.ts](test/support.ts) にあります。設定例にリモートの接続情報は含めていません。

## 往復の確認

1. `ensure_work` で安定した案件キーを渡し、`get_work_context` で最新の前提を取得します。カードは `create_cue`、改訂は現行版を指定する `revise_cue` です。[入力例](test/demo.ts) と [入力スキーマ](src/core/guards.ts) を参照してください。
2. UI で回答します。実行を伴う判断のみ Pull と Outbox に入ります。`steer` の実行には `execute: true` が必要です。
3. `list_pending_decisions` から取得し、`effective_confirmed_state_version` を `ack_decision.confirmed_state_version` として渡します。リースは5分です。実行直前に Work と原本を読み直し、変更があれば実行を止めます。外部ツールでの更新そのものは CueLoop の責務外です。
4. `report_execution` に証跡を付けます。期限切れは Pull、文脈取得、Inbox 表示、復旧操作時に隔離されます。`reconcile_execution` で外部の結果を照合し、未実行と確認できた場合に限り `resolution: "retry"` と `confirmed_no_effect: true` を渡します。

コア書き込みは操作ごとに `idempotency_key` が必須です。同じ要求の再送時だけ同じキーを使います。DB 内のリース・失効の時刻は Unix ミリ秒、MCP Events の `refreshBefore` は ISO 8601 です。

## 公開前の確認

[CI](.github/workflows/ci.yml) は push とプルリクエストで実行します。デプロイは行いません。復旧時は [ランブック](docs/runbook.md) を参照してください。

- Gitで公開予定のファイルをステージしたら、リポジトリ直下で **push 前に** `npm run check:public` を実行します。対象はインデックス上の全追跡ファイルです。履歴や未ステージの編集は対象外です。既知の機密形式やローカル専用ファイルの検出に加え、差分中の個人情報も目視で確認してください。push 後の検出では漏洩を防げません。
- `npm run check:migrations` は空のインメモリSQLiteに全マイグレーションを適用し、外部キーの定義と参照整合性を検査します。続いて上記の型チェックと全テストを実行してください。

## ローカル試験の境界

- [マイグレーション](migrations) はゼロ埋めした番号順にすべて適用します。直接の SQLite と Miniflare の D1 binding に共通の競合試験を実行します。小規模運用を想定し、コア更新は所有者単位の更新番号と試行 ID で競合を判定します。無関係な案件同士でも同一所有者なら再試行が発生します。
- [CPU 試験](test/cpu.test.ts) は起動後の workerd 子プロセスの累積 CPU 時間を `ps` で読み、各経路を80回実行して平均を求めます。プロセス参照を禁止する環境では計測できません。ローカルの D1 エミュレーターを含む参考値です。[OAuth 経路の内訳と実機での単独リクエスト計測](docs/phase1-readiness.md) は別に記録しています。
- [Events 試験](test/events.test.ts) は HTTPS の許可ホストを固定のローカル HTTP 受信サーバーに対応付けます。`HOOK_TRANSPORT` はテスト専用です。購読秘密は AES-GCM で暗号化し、更新時に新旧の鍵で一時的に署名します。再送は scheduled ハンドラーで検証します。実接続条件は下記参照。
- [モデル試験](test/models.test.ts) はマスク済み架空入力とモックの AI・GCP を使用します。評価は入力マスキング関数とバインディングを注入した場合だけ起動します。通常のローカル UI から外部モデルには送信しません。実データ用のマスキング規則とモデル品質の評価は今後の作業です。
- Wrangler 4.175.0 と互換フラグを [設定例](wrangler.example.jsonc) に固定しています。テスト用 workerd はフラグに対応した版を npm の overrides で指定しています。開発用 PIN 認証のまま公開しないでください。


## P0-B の配備

設定例を git 管理外の `wrangler.local.jsonc` にコピーし、`env.dev` の各値を置換します。環境名は `--env dev` です。既存 Worker の名前・アカウント・GCP binding を照合してから dry-run してください。開発 PIN は両ホスト未設定のループバックでのみ明示的に有効にできます。

- UI 全域と MCP 側の `/oauth/authorize` にだけ Access を適用し、各 AUD と共通 issuer を設定します。事前に users と auth_identities に本人確認済みの issuer・subject を登録してください。メールだけで自動登録はしません。
- `OAUTH_REDIRECTS` は許可する HTTPS コールバック URL のカンマ区切り完全一致リストです。DCR、S256 PKCE、本人の同意を経て、接続クライアントごとに agent が作成されます。resource は MCP URL（末尾 /mcp）、scope は cueloop または個別ツール名です。OAuth 用 KV と D1 は環境ごとに分離してください。
- 定期処理は5分間隔で期限切れリースを隔離し、Outbox を処理します。Events は追加同意が必要です。

## P0-C の購読

[購読更新の観測と復旧手順](docs/phase1-readiness.md#購読と復旧) を参照してください。通常は `HOOK_MAX_TTL_MS` を設定しません。検証時だけ、この値でサーバー側の有効期間をミリ秒単位で短縮できます。クライアントが指定した短い TTL を延長することはありません。

- OAuth は `cueloop events` または `list_pending_decisions events` の明示同意が必要です。従来のアクセストークンとリフレッシュトークンは従来の権限を維持します。0005 は元の全10ツールを許可する有効な OAuth クライアントだけ上限を広げ、認可元が不明な旧購読を停止します。
- `HOOK_KEY` は32バイトの乱数を Base64 化した Workers Secret です。既存鍵を上書きすると購読先と署名鍵を復号できなくなります。鍵の変更時は再購読が必要です。
- `HOOK_HOST` は管理者が確認した OpenAI の配送先ホスト1個を非公開設定に指定します。未設定では配送を拒否し、OAuth 購読試行時のホスト名だけを event_host_observation に残します。クライアントの申告値は信頼せず、正規クライアントの購読要求と照合します。Workers の global fetch で接続時の非公開 IP ブロックを使い、HTTPS のリダイレクトを禁止します。ローカルの実配送は不可です。
- 配送は少なくとも一度の方式で、再送の重複判定に eventId を使います。失効判定には D1 と OAuth Provider 1.4.2 の KV grant 形式を使います。ライブラリ変更時はテストを再実行してください。KV の伝播遅延や送信開始後の失効に備え、受領時にも必ず最新の判断を取得します。

## P0-D の固定入力比較

[実機検証記録](docs/p0-c-d-verification.md) にイベント起動の制約とモデル比較を記載しています。通常エントリは `src/index.ts` です。Workers AI の `AI` バインディング、WIF の `GCP`、非公開設定の `PROJECT` があっても通常のカードはモデルに送りません。

[比較用エントリ](src/benchmark.ts) は固定の架空3例だけを送ります。テスト用テーブル定義は [benchmark_jobs](test/bench-jobs.sql.txt) にあります。HTTP と通常の5分間隔の処理は既存の Worker に委譲します。時限検証時のみ比較用エントリに切り替え、毎分トリガー、専用の `BENCH_RUN`、Unixミリ秒の終了時刻 `BENCH_UNTIL` を指定します。スロット0〜5は各ケースのClef、Geminiの順、6は中断済みsignalの検証です。各ジョブを実行前に確保するため、自動再実行はしません。実機検証後は通常エントリへ戻し、臨時トリガーと比較用変数を外します。
