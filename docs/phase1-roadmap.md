# CueLoop Phase 1〜2 方針決定ログ（UI・運用保守・ハーネス・Eval）

**作成日：2026年12月18日**  
**位置付け：** [cueloop-v1-design.md](cueloop-v1-design.md)（v1.5・コア設計の正本）および [phase1-readiness.md](phase1-readiness.md)（Phase 0実機検証結果）を前提とした、Phase 1〜2 の方針決定記録。コア仕様の重複記載はせず、実装完了した項目は順次コード・CI・READMEへ吸収する。

---

## 1. Phase 0 完了時点の前提（E2E時間とインフラ判断）

- [P0-C / P0-D 実測](p0-c-d-verification.md) では、架空1件で人間の回答から `ack_decision` まで **41.547秒**、同じ回答から `report_execution` まで **49.415秒**。外部変更を伴わない `unapplied` の例で、Webhook受信時刻と実業務の所要時間は未計測。判定モデルの固定3例の応答中央値は Clef 2 が **183ms**、Gemini Decision 2 が **995ms**。
- **Workers CPU 方針**　[最終版の受領・報告4件](phase1-readiness.md) のリクエストCPUは起動記録なしで約5ms、起動記録ありで19〜22ms。Workers Paid に切替済み。Phase 1 ではコールドスタートの追加最適化を保留し、安定稼働を優先する。
- **購読・プラグイン方針**：`cueloop events` 付き接続1本に統一済み。フィルタなしの常設 `decision.created` 購読1本を維持し、自動更新を通常経路としつつ起動時・再接続時・未受領滞留時は Pull（`list_pending_decisions`）で補完する。

---

## 2. 3層ハーネス運用方針

| 層 | 正本 | 公開区分 | 内容 |
|---|---|---|---|
| **① プロトコル層** | Workers / D1（実装済み） | Public | 重複・静観・根拠必須・版鮮度・排他受領・冪等性をコードとDB制約で強制。 |
| **② 汎用振る舞い層** | [skills/cueloop/SKILL.md](../skills/cueloop/SKILL.md) | Public | 外部ツール非依存の CueLoop 作法（カード発行4分類・事前キャッチアップ・3段階着地・復旧ルール）。 |
| **③ 業務・個人 Playbook 層** | `docs/private-playbook.local.md`（`.gitignore` 対象） | Private | 業務固有の検索順・ツール別着地・データ境界・常設タスク指示。 |

### 2.1 Phase 1 ドッグフーディング運用ルール（合意事項）
1. **カード発行の起点（半自律・4カテゴリ）**：
   - 大量生成を防ぎつつ実用価値を測るため、自動カード化は以下4カテゴリに限定し、それ以外はチャットからの明示指示時のみ発行する：
     1. 返信・連絡準備（送信せず下書き／差分まで）
     2. 日程・段取り調整
     3. タスク管理の整理・分岐（既存タスクへの追記・子付け・方針判断）
     4. 資料・解析の方針確認（前回差分・目的変更・構成案の軌道修正）
   - 単なる情報共有・朝夜まとめ・担当外・静観中はカード化しない。
2. **完了時の通知ポリシー（ハイブリッド）**：
   - 状態管理の正本は D1（CueLoop）でありチャットではない。
   - **異常・未反映・要照合・原本版ズレ**（実行結果 `unapplied` / `failed` / `unknown`、配送状態 `needs_reconciliation`）は即時チャット通知する。
   - **正常完了**（`applied_in_place` / `prepared_safe_artifact`）は原則無言で CueLoop「結果」タブへ置き、朝夜まとめで一括報告する（慣らし期間の最初の数日のみ1行ログ出力を許容）。
3. **情報ハーネス（背景メモの整備）**：
   - 外部ツール（メール・チャット・タスク・予定表・共有ドライブ）に加えて不足しやすい「案件ごとの背景・判断基準メモ」は、まず **フラットな1フォルダ（案件メモ）＋ノート** を検索順に追加して段階的に補完し、確定した方針・制約は CueLoop の `Work.confirmed_state` に蓄積する。

### 2.2 Private Playbook テンプレート（匿名・Public 共有用）
リポジトリ外（または `*.local.md`）に置く Private Playbook は、以下の5節構成を標準とする：
1. **対象データ境界**：ドッグフーディング対象案件と、絶対に載せない機密・個人情報・外部送信禁止ルール。
2. **案件キー規約（`ensure_work`）**：既存タスク管理がある場合の `external_ref` 規則と、未起票案件の `dedup_key` 規則（`WORK_KEY_CONFLICT` 回避ルール含む）。
3. **事前調査順（情報ハーネス）**：CueLoop `get_work_context` → タスク管理 → メッセージ／議事録 → 案件メモフォルダ／ノート。
4. **ツール別着地マッピング**：操作ごとの `write_guard` と `applied_in_place` / `prepared_safe_artifact` の使い分け、既存リマインド cron との重複停止ルール。
5. **常設イベント受信タスクのプロンプト**：`decision.created` 受信 → Pull 照合 → `ack_decision` → 実行 → `report_execution` → 異常時のみ即時通知。

---

## 3. 判定モデル（Clef 2 / Gemini Decision 2）の Eval 先行導入計画

- **Phase 1 前半はモデル OFF**：最初からモデルを載せると効果差が測れず、また現行の簡易マスク関数は自由記述中の人名等を網羅できないため、Phase 1 前半は決定論ガード＋3層ハーネスのみで実業務を回す。
- **ベースライン収集 → オフライン Eval（Level 7）**：
  1. Phase 1 で実務カードと判断・実行結果（目安 30〜50 件）をベースラインとして D1 に蓄積する。
  2. 実データ向けのマスキング規則を確定する。
  3. 蓄積した実ケースに対し **Clef 2 vs Gemini Decision 2** のオフライン比較（`gate_verdict` / `suspected_missing_category`、モデル別の `top_probability` / `margin` 校正、偽陽性・見落とし分析）を実施し、設問・採用モデルを選定してから本番の非ブロッキング補助を ON にする。

---

## 4. UI・デザインシステム方針（4層分離・実データ後に実装基盤を決定）

デザインシステム（原則・トークン・操作文法）と UI 実装ライブラリを切り離し、特定のフレームワークへ早期ロックインしない方針とする。

- **配信方式（確定）**：本番 UI 移行時は **Cloudflare Workers Static Assets** として同一 Worker（`cueloop.<domain>`）から配信する（静的アセット配信は Worker CPU 枠を消費せず、`/api/human/*` と同一オリジンを維持。2ホスト境界・Access JWT 保護は `run_worker_first` 側で担保）。
- **進め方**：Phase 1 前半は現行の `src/ui/index.ts`（素の HTML/CSS/JS）で実データ往復を回し、実務カードの手触りを確認してから本番 UI へ移行する。
- **先に固める Layer 1〜3（技術非依存の CueLoop 固有デザインシステム）**：
  1. **信頼源（Provenance）の視覚分離トークン（W3C DTCG 準拠 CSS 変数）**：①一次事実（原文引用＋安全な `https://` リンク）、②AIの推測・未確認の仮定、③変更範囲 vs 触らない防波堤、④人間の確定した二次記憶、の4層を一目で区別できるセマンティック・トークンを定義する。
  2. **リスク別摩擦（Tiered Friction）と可逆性**：低リスクは軽く返せ、中〜高リスク（`work_wide`・原本更新等）は確定直前の防波堤で意図を確認し、受領前は常に差し替え・取消できる設計（Reversibility by Default）。
  3. **非同期待ちの状態言語**：回答後 40〜50 秒のエージェント起床待ちを前提とし、スピナーではなく「回答保存済み（閉じてOK）」「受領・作業中」「要照合（自動停止中）」「結果あり（人間可読な `evidence`＋`copyable_patch` の1タップコピー）」で状態を明示する。
  4. **日本語モバイル × 音声入力エルゴノミクス**：デジタル庁 DADS・SmartHR Design System・Linear の設計知見を参照し、日本語行間（1.6〜1.7）、入力欄 `16px` 以上（iOS 自動ズーム防止）、`44×44px` 以上のタップ領域、具体的動詞ラベル、下部固定確定バーを採用する。詳細オプション（`standing_constraints`・`reopen_policy`）は必要時のみ開示し、スマホに煩雑な整理フォームを再建しない。
- **Layer 4（実装基盤：Phase 1 実務の手触りで2案から選択）**：
  - **案①（ミニマル＆長寿命ルート）**：Web 標準ネイティブ（`<dialog>` / Popover API / Invoker Commands）＋ CSS 変数トークン ＋ 薄い TS（または Preact）。画面が1〜2枚のトリアージに収まるなら依存極小・長寿命で最適。
  - **案②（AI 拡張性＆モダン部品ルート）**：Vite + React + Tailwind CSS + Headless プリミティブ（Base UI / shadcn/ui 等、部品は5〜6個に厳選し不要な状態管理ライブラリは入れない）。結果画面からの継続指示（`parent_cue_id` 連鎖）・差分比較・Eval 比較・チーム設定画面へ拡張する見込みが強い場合に採用。

---

## 5. データ保全・冗長性・CI/CD・運用保守方針

### 5.1 データ記録・バックアップ（D1 前提）
- **短期ロールバック**：D1 Time Travel（Workers Paid で 30 日）＋ 後方互換マイグレーション（expand-contract）。
- **長期バックアップ＆移行**　定期エクスポート（`wrangler d1 export` のSQL）を暗号化し、非公開の保管先へ退避する。
- **復元時の重要ルール**　`pending_pickup` / `leased` の自動実行を止めて外部照合する。実行IDのない未受領行を直接 `needs_reconciliation` に書き換えない。
- **保持期間の分離**：判断台帳（`works` / `decisions`）と一時データ（`event_outbox` / `idempotency_receipts` / `copyable_patch` / ログ）の保持期間を分け、一時データは定期削除する。

### 5.2 冗長性・劣化運転・Cron 1本によるハウスキーピング
- **劣化運転の前提**（初期からマルチクラウド冗長は作らない）：
  - 判定モデル障害 → 非ブロッキング継続。
  - MCP Events 障害 → 未受領の判断を Pull で回収する。購読期限切れ中の判断は再購読だけでは届かない。410は該当購読を停止、413は該当配送のみ失敗。
  - OAuth / KV 不調 → `cl_pat_` 経路は独立稼働。
  - Cloudflare 全体障害 → 原本（外部システム）は無傷のため通常チャットへ一時退避。
- **Worker Cron（1本）の3責務**：
  1. Outbox 未配送イベントの指数バックオフ再送（実装済み）
  2. リース期限切れ（`leased` → `needs_reconciliation` / `unknown`）の自動スイープ（実装済み）
  3. 保持期限超過の一時データ自動パージ（Phase 1 後半で追加）

### 5.3 CI/CD（Public Repo × 非公開デプロイ設定の分離）
- [GitHub Actions CI](../.github/workflows/ci.yml) は PR / push ごとに次の4項目を検証する。
  1. 型チェック（`pnpm run check`）
  2. 全テスト（`pnpm test`、SQLite 単体 ＋ Workers D1 binding 結合）
  3. 空 DB への全 `migrations/*.sql` 順次適用と外部キー検査（`pnpm run check:migrations`）
  4. 機密・固有ID混入ガード（`pnpm run check:public`）。追跡中のローカル設定、未許可ドメイン、プロジェクト番号、Worker ID、PAT等の既知形式を検出する。公開前にもローカルで実行する。
- **CD（安全デプロイ）**：
  - Wrangler `>= 4.175.0` 固定、`wrangler deploy --dry-run` で `fetch_redirect_error` 互換フラグと `federated_credentials` バインディング（環境ブロックへ明記）を確認。
  - 問題時は `wrangler rollback` で即復旧。Phase 2 で `dev` / `prod` 2環境分離＋保護ブランチ CD へ移行。

### 5.4 運用可視化と復旧ランブック（4パターン）
- **可視化**：UI ヘッダーのヘルス表示（最終 Pull・最長未受領・アクティブ購読数：実装済み）＋ 管理用簡易ヘルス確認（未配送 Outbox・`needs_reconciliation` 件数・直近エラー）。
- [復旧ランブック](runbook.md) で以下の手順を確認できる。
  1. **誤デプロイ**：`wrangler rollback` で直前バージョンへ戻し、稼働バージョン ID と非公開設定を読み戻す。
  2. **DB 障害・誤操作**：D1 Time Travel で復元後、未完了の `Decision` を `needs_reconciliation` 扱いとして外部システムと照合する。
  3. **端末紛失**：Cloudflare Access の該当 Passkey を削除し、セッションを即時失効する。
  4. **トークン・資格情報漏洩**　対象PATを失効・再発行するか、対象OAuthクライアントを停止し、KVの該当トークンとgrantを失効させて再登録する。

### 5.5 段階導入マップ
- **Phase 1（個人ドッグフーディング）**：Workers Paid（Time Travel 30日）＋手動/週次エクスポート、Worker Cron 1本、GitHub Actions CI（4項目）＋手動デプロイ、WAF Rate Limit＋Billing Usage 通知、素UIで数件検証 → Layer 1〜3 定義＆Layer 4 選定（Web標準+CSSトークン vs React+Base UI）のうえ Static Assets 移行、3層ハーネス運用、判定モデル Eval 収集。
- **Phase 2（チーム展開・会社移行）**：日次自動暗号化バックアップ＋リストア訓練、異常滞留アラート、`dev`/`prod` 分離＋保護ブランチ CD、アカウント移行手順（Export/Import ＋ `auth_identities` 再紐付け）、日次キャップ＋GCP RPM Quota を備えた上で選定済み判定モデルを本番 ON。

### 5.6 コスト上限・爆死防止ガードレール（Paid 運用前提）
Workers Paid・GCP 課金有効化後は Free 枠の自動停止が外れるため、以下の決定論的ブレーキを段階ごとに必ず入れる：
- **Phase 1 開始時（必須）**：
  1. **Cloudflare WAF Rate Limit**（ゾーン無料1ルール）：`cueloop-mcp.<domain>` の `/oauth/*`（特に公開 DCR `/oauth/register`）へ IP レート制限を設定し、KV 書込・リクエスト連打を防ぐ。
  2. **Cloudflare Billing Usage 通知**（Workers / D1 / KV / Workers AI）＋ **GCP 予算アラート**（通知のみのため、物理上限は下記 Quota / コードキャップで担保）。
  3. **実装済み防波堤の維持**：`decision.created` 限定（AI自己ループ不可）、Outbox 最大リトライ上限＋指数バックオフ＋`410`/`413` 即停止、D1 インデックス＋`LIMIT`、Observability 本文ログ禁止（`console.*` ゼロ）。
- **判定モデルを本番 ON にする前（必須ブロッカー）**：
  1. **アプリ内ハードキャップ（`src/models.ts`）**：`assessments(created_at)` で D1 日次上限（例：200回/日）と最大入力長（例：16,000文字）をコードで強制停止する。
  2. **GCP Quotas の物理ブレーキ**：専用プロジェクトの Vertex AI 推論 RPM（毎分回数）を低く絞る。
  3. **一時データの定期パージ**：Cron に `event_outbox` / `idempotency_receipts` / 古い `copyable_patch` の保持期限パージを追加する。
