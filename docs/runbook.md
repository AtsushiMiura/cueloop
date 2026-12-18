# CueLoop 復旧ランブック

安全な管理端末で対象アカウント・環境・DBを照合する。障害発生時刻（UTC）、対象、直前の稼働版、対応記録を非公開で保管する。鍵・トークン・本文は記録しない。以下は復旧時だけ使う手順。例はリポジトリ直下の開発環境用。

## 1. 誤デプロイ

配備を止める。履歴から正常版を選び、現行スキーマ、必要なバインディングと秘密鍵に互換性があることを確認する。互換性がなければ切り戻さず、修正版を準備する。[Workerのロールバック](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/) でD1やKVの内容は戻らない。

```sh
npx --no-install wrangler deployments list -c wrangler.local.jsonc -e dev
npx --no-install wrangler rollback "${GOOD_VERSION:?}" -c wrangler.local.jsonc -e dev
npx --no-install wrangler deployments status -c wrangler.local.jsonc -e dev
```

正常版への配分100%と、同じWorker ID、D1・OAuth用KV・GCP・AI・Secret名、互換フラグ、2ホスト、Access保護、Cronを照合する。`workers_dev` と `preview_urls` は両方無効。認証済みInboxとPullの成功、未認証アクセスの拒否を確認する。

## 2. D1障害・誤操作

1. **復元前に書き込みを止める。** タスク・手動実行を停止し、両ホストを一時遮断、Cronを停止する。進行中の外部操作も確認する。InboxやPullもDBを更新する。復元直前のブックマークと、失効・実行・配送の記録を退避する。
2. [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) で事故直前の時刻をUTCのRFC 3339形式で指定する。現在と復元先を区別し、復元先のブックマークを確認してから最終行を実行する。復元先以降の変更は失われる。

```sh
npx --no-install wrangler d1 time-travel info DB -c wrangler.local.jsonc -e dev
npx --no-install wrangler d1 time-travel info DB --timestamp "${BEFORE_UTC:?}" -c wrangler.local.jsonc -e dev
npx --no-install wrangler d1 time-travel restore DB --bookmark "${RESTORE_BOOKMARK:?}" -c wrangler.local.jsonc -e dev
```

3. 遮断中にスキーマ・外部キー、復元で戻った認証情報・購読・未配送Outboxを点検し、失効を再適用する。復元点以降に消えた受領・報告・冪等キーも退避記録と外部履歴で照合する。外部の変更は巻き戻らない。
4. `pending_pickup`・`leased` はすべて**要照合扱い**で隔離する。実行IDがあるリースは期限後に管理下でPullし、`needs_reconciliation` と実行の `unknown` を確認する。外部照合後に `reconcile_execution` で閉じる。`retry` は副作用なし・版一致・再試行が必要な場合だけ。
5. **実行IDのない未受領行は状態列だけ変更しない。** 自動処理停止中に原本を確認する。反映済みなら二重実行せず、未受領の回答を人間が取り消し、照合結果を別途記録する。未反映で有効な判断だけ再開する。未確定のまま復旧できない案件は遮断を維持する。旧イベントの再送可否を確認後、UI・MCP・購読・Cronを順に戻し、Pullと未受領件数を照合する。

## 3. 端末紛失

Zero Trust の Team & Resources → Users で本人を特定。User identity → Passkeys から紛失した[パスキーを削除](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/passkeys/)し、対象ユーザーの Action → Revoke → [Revoke sessions](https://developers.cloudflare.com/cloudflare-one/team-and-resources/users/seat-management/) で全アプリのセッションを失効する。再登録に使えるメール・IdP・同期先も保護する。必要なら `auth_identities.status='disabled'` で対象本人の利用を停止する。端末に残ったPATやOAuthは次項で個別に失効する。本人確認後、安全な端末で再登録し、旧セッション拒否と新規ログインを確認する。

## 4. PAT・OAuthの漏洩

所有者と対象IDを照合してから該当行だけを変更する。関連する `event_subscriptions` は `stopped` とし、送信済みイベントと既存リースの影響も調べる。

- **PAT**　`agent_tokens` の対象 `owner_user_id`・`agent_id`・`token_id` に `status='revoked'` と `revoked_at`（Unixミリ秒）を設定する。新しいIDと暗号学的乱数32バイトのbase64urlに `cl_pat_` を前置した新トークンを発行し、D1には全文のSHA-256小文字hexと識別用接頭辞だけを保存する。平文は安全な保管先にのみ渡す。
- **OAuth**　対象の `agent_clients`（所有者・`agent_id`・`auth_type='oauth'`）をまず `disabled` にする。OAuth用KVで対象ユーザーとクライアントに属する全grantを特定し、それぞれの `token:<user>:<grant>:` 配下を全ページ削除後に `grant:<user>:<grant>` を削除する（Provider 1.4.2 の `revokeGrant` 相当）。grant単独削除では既発行のアクセストークンが残る。旧クライアントは停止したまま新しいクライアントIDで再登録・再同意し、旧委任先も確認する。

旧資格情報の拒否、新接続の最小権限とPull成功、イベント利用時は有効購読1件を確認する。漏洩した資格情報をログやコマンド履歴に残さない。
