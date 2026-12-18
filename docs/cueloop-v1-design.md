# CueLoop v1 コア設計書（合意ベースライン）

**作成日：2026年12月17日**  
**版：v1.5（最終レビュー反映・WIF実機疎通済み・P0-A着手確定版）**  
**リポジトリ方針：コア本体・汎用スキルは Public 公開可能な設計とし、業務・個人固有の設定は Private 層へ分離する。**

---

## 1. コンセプトとコア定義

> **CueLoop ＝ エージェント間で共有できる「外部の二次記憶（判断・制約・静観）」＋ 根拠を強制する決定論的MCPハーネス ＋ スマホから途中でハンドルを切れる軽量Inbox（＋ 非ブロッキングな判定モデル検品枠）**

CueLoop はスマホ承認UI単体の名称ではなく、**プロアクティブエージェントの仕事 → 確認依頼 → 人の方向修正・判断 → 結果の引き取り・作業再開・検証**までの循環全体を指す。

### 1.1 解決したい本当の課題
1. **認知負荷の分散と「アイディアを作る時間」の確保**：やりかけの案件の前提・待ち状態・リマインドを人間の頭で保持し続ける負荷を、外部の二次記憶とエージェント側へ逃がす。
2. **「承認」ではなく「仕事の途中でハンドルを切る」体験**：外出先で一言返すだけで、PCに戻ったときには調べ直しや指示の出し直しなしに、自分にしかできないレビューから始められる状態を作る。
3. **単一スレッドの記憶劣化とマルチエージェント引き継ぎの解消**：`ChatGPT / dots` の見えないメモリ劣化を防ぎつつ、`Codex` / `Astra` 等のサブエージェントや将来のエージェント差し替えでも同じ前提・制約を引き継げるようにする。
4. **「絶妙にちょっと違う」細部の矜持を守る**：エージェントによる無断の全文置換や書式・署名破壊を構造的に防ぐ。

### 1.2 今後も壊れないための設計思想（Poteto 逆信頼ピラミッド × Level 0〜7）
- **CueLoop 自体は「グラフ実行オーケストレーター」にならない**：モデルや実行基盤が進化・交代しても腐らない **「決定論的な境界・二次記憶・人間ゲート・完了証跡」** の土台に徹する。
- **決定論 vs 非決定論の明確な分離**：
  - **決定論（コード・DB制約・スキーマ）**：重複排除、静観ブロック、版管理（`Cue.revision`・`confirmed_state_version`・`target_ref.version`）、根拠・非変更範囲の必須検証、冪等性、排他受領（claim/lease）、確定状態と作業メモの分離、完了証跡の構造。
  - **非決定論（エージェント／判定モデル／人）**：情報収集・差分抽出・下書き作成、曖昧な前提見落としの型付き分類、仕事の目的転換・最終判断。
- **Level 7（Learning）の向き**：繰り返し発生する手直しやノイズをプロンプト追記で誤魔化さず、ログから抽出して**下層の決定論的な仕組み（スキーマ制約・静観ルール・専用パッチツール・判定モデルの型付き分類）へ押し下げる**。

| 成熟度ラダー | CueLoop が担う役割 |
|---|---|
| **L1–2: Harness（Hands / Memory）** | `Work` 単位の外部二次記憶、静観ルール、MCP入力スキーマの強制 |
| **L3–4: Loop（Check / Feedback）** | サーバー側の構造エラーによる自己修正ループ、排他受領と `ack` 復唱、観察可能な完了証跡、判定モデル検品 |
| **L5–6: Graph（Shape / Gates）** | `Work` 配下の `Cue` 連鎖（`parent_cue_id`）と影響範囲を限定する人間ゲート（どの実行基盤からも接続可能） |
| **L7: Learning** | `Cue`・`Decision`・`Execution`・`Assessment` の構造化トレースを元に、頻出課題を決定論的ツール／制約へ昇格 |

---

## 2. 全体アーキテクチャと責任分界

```mermaid
flowchart LR
    subgraph Agents["差し替え可能なエージェント群 (Private Playbook保持)"]
        D["ChatGPT / dots<br/>(M365接続・起点)"]
        C["Codex / Astra<br/>(クラウド / ローカル委任)"]
    end

    subgraph CueLoop["CueLoop Core (Public設計 / 単一Cloudflare Worker・2サブドメイン)"]
        MCP["cueloop-mcp.<domain><br/>MCP / OAuth 2.1 / cl_pat_ (直接接続)"]
        HAPI["cueloop.<domain><br/>UI + Human API (Access必須)"]
        DB["D1: 5プリミティブ + Outbox + Idempotency"]
        KV["KV: OAuth 2.1 専用 (結果整合)"]
        DM["DecisionModelAdapter<br/>Clef 2 / Gemini Decision 2 (WIF鍵レス実証済み)"]
    end

    EXT["外部システム (任意)<br/>M365 / Linear / GitHub 等"]
    U["スマホ / PCの人間"]

    D <-->|"MCP (Pull正本 + Events起動)"| MCP
    C <-->|"MCP / HTTP Pull (cl_pat_)"| MCP
    MCP <--> DB
    MCP <--> KV
    MCP -.->|"非同期・非ブロッキング"| DM
    U <-->|"Cloudflare Access JWT"| HAPI
    HAPI <--> DB
    D & C <-->|"既存の認可で取得・更新"| EXT
    HAPI -.->|"原本・タスクへ遷移"| EXT
```

### 2.1 「薄いInbox／厚いエージェント」の原則
- **エージェント側**：M365・Linear・GitHub等からの情報取得、差分整理、成果物作成、原本の版照合、カード登録、判断結果の引き取り、作業再開、外部システム更新。
- **CueLoop 側**：二次記憶（確定状態・制約・静観）の保持、決定論的カード検証、スマホUI表示、人の判断の不変記録、排他受領・実行証跡の管理、Outbox配送、判定モデルの非ブロッキング評価。
- **CueLoop 自体に M365 Graph 権限は持たせない**。原本は既存保管先に残し、D1 には判断に必要な要約・引用・差分・リンク・版識別子のみを置く。
- **既存実装からの流用と差別化**：`chatwork-mcp-workers` 系の Wrangler構成（`nodejs_compat`・Preview無効化）、TypeScript / Zod、`createMcpHandler`、hostname/Origin検証、非PII診断ログ、`unknown` 再送禁止設計を踏襲する。一方、OAuth 2.1（KV併用）＋ `cl_pat_` 共存、D1永続化、MCP Events は新規実装とし、Cloudflare MCP Portal は経由せず `cueloop-mcp.<domain>` を直接 ChatGPT へ接続する。
- **Public リポジトリ衛生管理**：固有ドメイン名、GCP プロジェクトID/番号、Worker ID、WIF プロバイダパス、請求先名はリポジトリへ直書きせず、`wrangler.example.jsonc` のみコミットし実値はローカル設定へ分離する。`.gitignore` には **`mise.local.toml`、`wrangler.local.jsonc`、`.env*`、`.dev.vars*`、`.wrangler/`、DBダンプ、実測ログ** を明示的に含める。
- **KV と D1 の厳格な分離**：KV は他拠点反映に60秒以上かかる結果整合性のため OAuth 2.1 ライブラリ専用に限定し、排他制御・即時失効・Outbox はすべて D1 に置く。

### 2.2 公開リポジトリ対応の「3層ハーネス分離」

| 層 | 配置場所 | 公開区分 | 役割 |
|---|---|---|---|
| **① プロトコル層** | CueLoop Workers（MCP定義・サーバー検証・DB制約） | **Public** | `facts` / `will_not_touch` 等の構造、重複・静観・版ズレ・排他受領をコードとDB制約で決定論的に強制。 |
| **② 汎用振る舞い層** | CueLoop リポジトリ内 Skill（`SKILL.md` 等） | **Public** | M365/Linear固有の記述を一切含めない汎用作法（事前キャッチアップ、原文と推測の分離、原本版照合、非破壊パッチ、`ack` 復唱）。 |
| **③ 業務・個人Playbook層** | 各自の `dots` カスタム指示／非公開設定 | **Private** | M365の検索順、Linearの運用先、文体・書式・署名のこだわり、自動送信禁止ルール等。 |

### 2.3 Linear（外部タスク管理）との棲み分け
- **Linear（または任意のタスク管理・無しでも可）＝ 仕事の正本（Stock）**：人間作業も含めた全タスクの優先順位・期限・担当・完了。
- **CueLoop ＝ AIからの返球待ち・軌道修正（Flow）＋ エージェント間の二次記憶**：PCから離れていてもAIをアンブロックできる対象だけを表示。
- **完全疎結合**：CueLoop は Linear に依存せず、任意の `external_ref: { provider, id, title, url }` を添えられるだけにする（`ensure_work` 時の同一案件照合キーとしても活用）。Linear を使わないチームメンバーでも `Work` 単位で完結する。

---

## 3. コアデータモデル（普遍的な5プリミティブ + 認証・Outbox）

### 3.1 `Work`（外部の二次記憶・案件の器）
**人間の確定事項とエージェントの作業メモを物理的に分離し、記憶汚染と同時上書きを防ぐ。**

- `work_id`: 一意ID
- `owner_user_id`: 所有者（内部 `user_id`）
- `dedup_key` / `external_ref`（**新規作成時は少なくとも一方を必須**とし、静観・重複ガードの迂回を防ぐ。`(owner_user_id, dedup_key)` および `(owner_user_id, external_ref.provider, external_ref.id)` で一意照合し、両者指定時に異なる `Work` を指す場合は競合エラーとする）
- `title`: 案件名
- `external_ref` (optional): `{ provider, id, title, url }`（Linear / SharePoint / Teams 等）
- `confirmed_state_version`: **整数バージョン**（`confirmed_state` 更新のたびに単調増加。Cue作成・受領・実行直前に照合）
- `confirmed_state`（**人間の `Decision` または明示操作でのみ更新可。エージェント要約は絶対に入れない**）:
  - `current_goal`: `{ text, decision_id, confirmed_at }`
  - `standing_constraints[]`: `[{ text, decision_id, confirmed_at }]`（案件内で継続適用される制約。根拠となった `decision_id` と原文を必須保持）
  - `suppression`: `{ state: "active" | "muted" | "resolved_elsewhere", reopen_policy: "manual_only" | "new_source_fact", reason, reopen_condition, muted_at, updated_at }`
- `work_agent_notes`（**別テーブルで `(work_id, agent_id)` 単位に分離**。`dots` と `Astra` が同時更新しても互いを消さない）:
  - `summary`: 当該エージェントの作業進捗メモ
  - `latest_artifact_refs[]`: 最新成果物へのリンク・版情報
  - `updated_at`, `note_version`（楽観ロック）

### 3.2 `Cue`（`cues` ＋ `cue_revisions` 分離・決定論的ゲート＋根拠ハーネス）
1枚のカードはタスクではなく **「1つの意思決定・軌道修正ポイント」** を表す。**`cues`（現在状態・所有者・`work_id`）と `cue_revisions`（版ごとの提示内容・根拠・操作範囲）を別テーブルに分離**し、`Decision` は `(cue_id, revision)` を参照する。

- **DB制約**：`cues` テーブル上で `work_id` に対し **`status IN ('pending', 'deferred_to_pc')` の部分 UNIQUE INDEX** を張り、未解決またはPC確認待ちの案件への重複登録を物理的に防ぐ。
- `cue_id`, `work_id`
- `parent_cue_id` (optional): 連鎖参照（「この版を残して、ここから続ける」を実現）
- `revision`: カード自身の版番号（提示中の黙った書き換え禁止、更新時はインクリメント）
- `confirmed_state_version`: このカード作成時点で前提とした `Work.confirmed_state_version`
- `target_ref` (optional): 編集対象原本の版と書き込み保証水準（**プロバイダー単位ではなく操作単位で指定**、`Cue.revision` と明確に分離。**P0-A〜Phase 1 では原則「1 Cue ＝ 1更新対象・1主要操作」に限定**し、`write_guard` の曖昧さを防ぐ）
  ```json
  {
    "provider": "outlook",
    "id": "draft_789",
    "url": "https://...",
    "version": { "kind": "change_key", "value": "opaque-version" },
    "write_guard": "expected_version"
  }
  ```
  - `write_guard`: `"expected_version"`（更新ツールへ期待版を直接渡せる） / `"read_compare"`（更新直前に再取得して比較） / `"none"`（信頼できる比較手段なし）
- `allowed_operations[]` / `forbidden_operations[]`: 許可される操作・禁止操作（例：`["patch_time"]` / `["send", "replace_body"]`）
- `presentation_mode`: `"framed_proposal"`（1案に絞る軽微修正・事務系） / `"evidence_first"`（解釈が割れる・目的が動きうる案件。原文・差分を最上部に置く）
- `question`: 今回決めてほしい一点・なぜ今聞くか
- `facts[]`（**必須**）: `[{ fact_type, source_id_or_url, quote_or_fact, source_label, observed_at }]`（原文・一次事実。プレースホルダー禁止）
- `diff_summary`: 前回との差分
- `unverified_assumptions[]`: 前回と同じと仮定したが未確認のこと（違えば次工程が変わるものに絞る）
- `will_change[]` / `will_not_touch[]`（**必須**）: 確定後の変更範囲と絶対に触らない範囲（プレースホルダー禁止）
- `non_blocking_work` (optional): 回答待ち・PC保留の間でも進められる作業
- `options[]` (optional): `[{ id, label, action_verb, is_recommended? }]`
- `side_note` (optional): 依頼範囲外の小さな気づき（通知しない・未読件数に足さない・空欄可）
- `continuation`: `{ target_agent_id?, resume_ref?, next_step_hint? }`
- `status`: `"pending" | "deferred_to_pc" | "decided" | "superseded" | "cancelled" | "resolved_elsewhere"`

### 3.3 `Decision`（不変の判断記録＋排他受領）
**`Decision` は不変（Immutable）とする。** 受領前に人間が回答を差し替える場合は、旧 `Decision` を `revoked` にして新 `Decision` を作成する（受領との競合は第4章の条件付き更新で排他制御）。

- `decision_id`, `cue_id`, `revision`（対象カード版を固定。旧版への回答は拒否）
- `actor_user_id`, `decided_at`（サーバー側で認証セッションから確定）
- `action_type`: `"proceed" | "steer" | "defer_to_pc" | "mute" | "resolve_elsewhere" | "cancel"`
- `selected_option_id` (optional): 選択した案（仮置き＋追記を1回答として確定）
- `instruction` (optional): 自然言語・スマホ音声入力による条件付け／目的変更／自由指示
- `scope`: **既定値は `"one_off"`**（`Decision` のみに保持）。**`"work_wide"` は人間が明示した場合のみ** `Work.confirmed_state`（＋`confirmed_state_version + 1`）へ原文＋`decision_id` 付きで反映。
- `effective_confirmed_state_version`: **この回答の反映後（`work_wide` / `mute` / `resolve_elsewhere` で版が進んだ場合はその新しい版）の `Work.confirmed_state_version`** を保存する。これにより `work_wide` 回答が自分の `ack_decision` を自己失効させるバグを防ぐ。
- `reopen_policy` / `reopen_condition` (optional): `mute` 時の解除方針（既定 `"manual_only"`、または `"new_source_fact"`）
- `validity`: `"active" | "revoked"`
- `delivery_status`: **`"not_required" | "pending_pickup" | "leased" | "needs_reconciliation" | "completed" | "failed"`**
  - `proceed` および実行を伴う `steer` のみ `"pending_pickup"` とし、`defer_to_pc`・`mute`・`resolve_elsewhere`・`cancel` は **`"not_required"`**（Pull / Outbox の対象外）とする。
- `claimed_by`, `lease_expires_at`, `active_execution_id`: 排他受領・クラッシュ検知用
- `idempotency_key`: 全書き込み共通の冪等キー（`idempotency_receipts` で管理）

### 3.4 `Execution`（観察可能な完了証明：Poteto Control-Glass）
エージェントの自己申告「できました」を信じず、**復唱と実証跡＋3段階の正直な着地**を記録する。

- `execution_id`, `decision_id`, `agent_id`
- `checked_confirmed_state_version`: 受領・実行直前に照合した `Work.confirmed_state_version`
- `checked_target_version` (optional): 実行直前に確認した原本の版
- `ack_summary`: エージェントが解釈した実行範囲と「やらないこと」の復唱
- `status`:
  - `"leased" | "running"`
  - `"applied_in_place"`: 原本・タスクへ安全に反映完了
  - `"prepared_safe_artifact"`: 原本を壊す恐れがあるため、安全な形で準備（**コピー無限増殖を防ぐため、原則「1タップコピー用の最小差分スニペット」または「1本だけの作業用ドラフト上書き」とする**）
  - `"unapplied"`: 権限エラー・原本版ズレ・ツール制約・指示矛盾のため未反映
  - `"failed" | "unknown"`: 実行失敗またはタイムアウト（`unknown` は外部副作用の有無を照合するまで無条件再実行しない）
- `evidence`: `{ applied_changes[], untouched_verified[], artifact_refs[], copyable_patch?, note }`

### 3.5 `Assessment`（判定モデル＆Level 7 学習ログ）
Clef 2 および Gemini Decision 2 は自由記述生成ではなく**定義済み選択肢・確率スコアの評価モデル**であるため、共通の `DecisionModelAdapter` を通じて型付き分類と確率分布を保存する。

- `assessment_id`, `cue_id`, `revision`
- `provider` (`"workers_ai"` | `"vertex_ai"` | `"gemini_api"`), `model_id`（**Gemini レスポンスには `model` が含まれないため、リクエスト側から必ず保存する**）, `prompt_version`
- `answers`: 各質問（`gate_verdict`・`suspected_missing_category`・Phase 2 多軸）ごとに **`{ choice, probabilities, confidence }`** を保存する。
  - **モデル間の `confidence` 差異（重要）**：Gemini Decision 2 の `confidence` は **`choice` 型の場合**最大選択確率そのものだが、Clef 2 は確率分布の形状から算出する統計値である。したがって**両モデル共通で `confidence >= 0.9` のような単一閾値は使用しない**。`confidence` は各モデルの生値を保存し、評価・比較時には `probabilities` から算出する **`top_probability`（最大選択確率）** と **`margin`（1位−2位の確率差）** を補助指標としつつ、閾値はモデル別に校正する。
  - `gate_verdict`: `"ask_human" | "return_for_more_info" | "likely_duplicate_or_muted"`
  - `suspected_missing_category`: `"deadline" | "owner" | "scope" | "source_version" | "purpose" | "other" | "none"`
- `usage`（`input_tokens`, `neurons?`, `latency_ms`）, `error`

### 3.6 認証主体・冪等性・イベント購読・Outboxテーブル
- `users`: `{ user_id, display_name, created_at }`
- `auth_identities`: `{ identity_id, user_id, issuer, subject, email, status }`
- `agent_clients`: `{ agent_id, owner_user_id, name, auth_type, scopes[], status, created_at }`（永続的なエージェント識別子）
- `agent_tokens`: `{ token_id, agent_id, owner_user_id, token_prefix, token_hash, status, expires_at?, revoked_at?, created_at }`（`cl_pat_` 認証情報を分離し、履歴を失わず安全に再発行・失効可能にする）
- `idempotency_receipts`: `{ owner_user_id, actor_id, operation, idempotency_key, request_hash, result_ref, created_at }`（全書き込み共通。同一キー・同一ハッシュなら既存結果を返却、同一キー・異なるハッシュなら `409 IDEMPOTENCY_CONFLICT` で拒否）
- `event_subscriptions`: `{ subscription_id, agent_id, owner_user_id, event_types[], filters_json, callback_url, signing_secret_enc, next_signing_secret_enc?, key_version, cursor?, refresh_before, status }`（購読IDは認証主体・callback URL・イベント名・正規化引数から決定し、更新時の重複購読を防止）
- `event_outbox`: `{ event_id, subscription_id, event_type, payload_json, status, attempt_count, next_attempt_at, last_http_status, created_at }`（Transactional Outbox。複数購読先へのファンアウト対応のため **`(event_id, subscription_id)` で一意**）

---

## 4. 状態遷移・D1競合制御・MCP Events 配送保証

### 4.1 Decision × Execution 状態遷移表

| 操作 / イベント | 前提条件（DB条件付き検証） | `Decision` / `Work` の変化 | `Execution` の変化 | 競合・異常時の挙動 |
|---|---|---|---|---|
| **人間が回答確定（実行あり：`proceed` / 実行伴う `steer`）** | `Cue.status IN ('pending','deferred_to_pc')`、かつ `Cue.revision` と `Work.confirmed_state_version` が一致 | `work_wide` 指定時は `Work.confirmed_state` 更新（版+1）。新 `Decision` 作成（`validity='active'`, `delivery_status='pending_pickup'`, `effective_confirmed_state_version` 保存）＋同一バッチで `event_outbox` 登録 | — | 版ズレなら `409 STALE_VERSION`、冪等キー一致なら既存返却、購読0件でOutbox 0行は正常 |
| **人間が回答確定（実行不要：`defer_to_pc` / `mute` / `resolve_elsewhere` / `cancel`）** | 同上（`Cue.revision` と `Work.confirmed_state_version` 一致） | `Decision` は **`delivery_status='not_required'`**（Pull/Outbox対象外）。`mute` / `resolve_elsewhere` は `Work.confirmed_state.suppression` へ明示反映（版+1、`effective_confirmed_state_version` 保存） | — | 通常PullにもMCP Events起動対象にも載らない |
| **人間が回答差し替え** | 旧 `Decision.validity='active'` かつ `delivery_status='pending_pickup'` | 旧を `validity='revoked'` へ条件付き更新。旧が `work_wide` だった場合は該当 `decision_id` の `Work.confirmed_state` 効果を取り消し・再計算（版+1）。新 `Decision` 作成 | — | 既に `leased` 以降なら差し替え不可を明示（停止・新指示へ誘導） |
| **エージェント受領 (`ack_decision`)** | `validity='active'` かつ **`delivery_status='pending_pickup'` のみ**、かつ `Work.confirmed_state_version == Decision.effective_confirmed_state_version` | `delivery_status='leased'`, `claimed_by`, `lease_expires_at`, `active_execution_id` を条件付き更新 | 新規作成（`status='leased'`, `ack_summary` 記録） | 先取・差し替え済み・版ズレなら `isError: true`（`ALREADY_CLAIMED` / `DECISION_REVOKED` / `STALE_CONFIRMED_STATE`） |
| **実行完了・着地報告 (`report_execution`)** | `Execution.execution_id == Decision.active_execution_id`、かつ `agent_id` 一致、かつ **`Execution.status IN ('leased','running')`**（終端状態の上書き禁止） | `applied_in_place` / `prepared_safe_artifact` / `unapplied` → `delivery_status='completed'`、`failed` → `'failed'` | 指定終端ステータス＋`evidence` 記録 | 既に終端済み・別エージェント再取得済みなら拒否し競合を明示 |
| **ack直後クラッシュ（リース期限切れ）** | `delivery_status='leased'` かつ `lease_expires_at < now` | **`delivery_status='needs_reconciliation'`** へ遷移（通常 `ack_decision` の対象外に隔離） | 旧 `Execution` を **`unknown`** へ遷移 | 外部副作用の照合完了（明示的復旧操作 `reconcile_execution`）まで通常の再実行を禁止 |

### 4.2 D1 `db.batch()` における競合制御と冪等性ルール
SQLite / D1 では `db.batch()` 内の条件付き `UPDATE` が **0件更新になっても SQL エラーにならず、後続の無条件書き込みがそのまま実行されてしまう**。また `meta.changes` はコミット後の観測値であり、検査だけでは巻き戻せない。これを防ぐため、以下を実装の必須ルールとする：
- 排他受領・回答確定・回答差し替えの `db.batch()` では、**後続のすべての `INSERT` / `UPDATE`（`executions` 作成、`cues` 更新、`works` 更新、`event_outbox` 登録、`idempotency_receipts` 登録）を、先行する勝者更新の成功条件（`WHERE EXISTS (...)`）に従属させる**。
- `event_outbox` については、アクティブ購読が0件のとき `INSERT ... SELECT ... FROM event_subscriptions` が 0行になるのは正常挙動であり、失敗とみなさない（勝敗判定は `Decision` / `Execution` の変更行数で行う）。
- 全書き込み操作は `idempotency_receipts` で `(owner_user_id, actor_id, operation, idempotency_key)` と `request_hash` を照合し、同一内容の再送は既存結果を返却、異なる内容の同一キー再利用は拒否する。

### 4.3 Transactional Outbox と MCP Events 公式仕様準拠
**位置付け：MCP Events は「起動のきっかけ（Push）」、D1 + Pull（`list_pending_decisions`）が「未処理状態の正本」。**
- **Transactional Outbox**：`Decision` 保存と `event_outbox`（`(event_id, subscription_id)` 一意）への登録を同一 D1 バッチで実行し、Webhook 配送失敗時もイベントを失わない。
- **初期公開イベントと最小ペイロード（本文ゼロ原則）**：
  - 自己再起動ループを避けるため、初期公開イベントは **`decision.created` のみ**に限定する（`cue.created` は初期対象外）。
  - Webhook 本文には原文・指示・個人情報を一切載せず、以下の最小構造のみを配送する。詳細はエージェント側が認証済み `get_work_context` で取得する：
    ```json
    { "eventId": "evt_123", "name": "decision.created", "timestamp": "2026-12-17T14:00:00Z", "data": { "work_id": "work_123", "decision_id": "dec_456" }, "cursor": null }
    ```
- **OpenAI MCP Events（`2026-07-28` 仕様）準拠ポイント**：
  - Cloudflare MCP Portal の Events 透過は未確認のため、**`cueloop-mcp.<domain>` を ChatGPT へ直接接続**する。
  - 購読IDは認証主体・`callback_url`・イベント名・正規化引数から決定し、更新時の重複購読を防ぐ（P0-C前段で `initialize` と `server/discover` 双方の対応可否を確認）。
  - 購読リクエストの `ttlMs` はクライアント希望値とし、サーバーは実際の有効期限を `refreshBefore` で返す。
  - 購読開始時は署名付き challenge による `callback_url` 検証を実施する。
  - 配送直前に **`Decision.validity == 'active'`**（失効・差し替えされていないか）を再確認する。
  - 配送時は Standard Webhooks 仕様の HMAC 署名（`webhook-id`, `webhook-timestamp`, `webhook-signature`, `X-MCP-Subscription-Id`）を付与し、署名鍵ローテーションに対応する。
  - 再配送では **`eventId` を維持しつつ、署名時刻と署名を更新**する。
  - **`410 Gone` は購読失効として購読を停止**、**`413 Payload Too Large` は該当配送のみ失敗扱いとし購読全体は維持**する（いずれも再送しない）。
  - Webhook の `2xx` は「配送受付」のみを意味し、作業再開の確認は `ack_decision` で行う。
- **SSRF 防御（必須）**：challenge・通常配送の双方で、公開 HTTPS 限定・プライベートIP／ローカルアドレス拒否・`redirect: "error"`（**互換フラグ `fetch_redirect_error` 必須**）・配送直前の購読所有者／有効性再確認を必須とする。

---

## 5. 決定論的ガードと改訂 MCP ツール契約

### 5.1 サーバー側で厳格に弾く決定論的ガード（`create_cue` / `revise_cue` 両方に適用）
客観的な違反だけを機械的に弾き、**MCP ツールエラー（`isError: true` + 構造化ペイロード）**でエージェントの次の行動を指示する。

1. **重複カードブロック（`OPEN_CUE_EXISTS`）**：同一 `work_id` に `pending` または `deferred_to_pc` のカードが既に存在する場合（部分 UNIQUE INDEX 保証）、新規 `create_cue` を拒否 → `suggested_action: "revise_cue"`。
2. **静観・別経路完了ブロック（`WORK_MUTED` / `WORK_RESOLVED_ELSEWHERE`）**：
   - `resolved_elsewhere` の案件への登録・改訂を拒否 → `suggested_action: "stop"`。
   - `muted` の案件：
     - `reopen_policy: "manual_only"`（既定）→ 無条件ブロック（`suggested_action: "stop"`）。
     - `reopen_policy: "new_source_fact"` → 取得時刻（`observed_at`）だけでは古い資料の再取得で抜けるため、`reopen_evidence: { source_id_or_url, source_version?, occurred_at, fact_hash, quote }` として **`occurred_at > muted_at`（原本上の発生・更新日時）かつ静観前と異なる版／事実ハッシュ** が揃った場合のみ再提案を許可。
3. **根拠・範囲欠落・プレースホルダー排除（`MISSING_EVIDENCE_OR_SCOPE`）**：`facts`・`will_change`・`will_not_touch` が空、空白のみ、または無意味なプレースホルダー（「確認済み」「特になし」「N/A」等）の場合は拒否 → `suggested_action: "fill_required_fields"`。
4. **確定状態の鮮度チェック（`STALE_CONFIRMED_STATE`）**：エージェントが前提としている `confirmed_state_version` が最新と異なる場合は拒否 → `suggested_action: "call_get_work_context"`。

**構造化エラー返却例（MCP `isError: true`）**：
```json
{
  "code": "OPEN_CUE_EXISTS",
  "existing_cue_id": "cue_123",
  "current_revision": 3,
  "retryable": false,
  "suggested_action": "revise_cue"
}
```

### 5.2 改訂 MCP ツール一覧（10ツール）
※ 人間の `submit_decision` は Web UI 専用 API とし、エージェント向け MCP ツールには公開しない。

| ツール名 | 用途 |
|---|---|
| `ensure_work` | `external_ref (provider, id)` または `dedup_key` で既存 `Work` を解決、未存在時のみ冪等に新規作成（別 `work_id` 乱立防止） |
| `get_work_context` | `confirmed_state`（＋`confirmed_state_version`）、各エージェントの作業メモ、現在の `Cue`、直近 `Decision`、未完了 `Execution`、成果物の版を一括取得 |
| `list_active_works` | 進行中・静観中の `Work` 一覧を取得 |
| `update_work_notes` | 自分の `agent_id` の `work_agent_notes` のみ更新（`confirmed_state` は変更不可） |
| `create_cue` | 根拠・原本版・操作範囲付きのカードを登録（全決定論的ガード適用） |
| `revise_cue` | 既存カードの前提変更・補足に伴う新版（`revision + 1`）提出（同ガード適用） |
| `list_pending_decisions` | 自分宛て／取得可能な `delivery_status = 'pending_pickup'` の `Decision` を Pull 取得（未処理状態の正本）。あわせて `needs_reconciliation` 件数・IDを別枠で通知 |
| `ack_decision` | 条件付き更新で `pending_pickup` を排他受領（claim/lease）し、`effective_confirmed_state_version` 照合＋`ack_summary`（復唱）を記録（期限切れの自動再受領は禁止） |
| `reconcile_execution` | リース期限切れ（`needs_reconciliation` / `unknown`）に対し、外部副作用の有無を照合した証跡を添えて完了確定または明示的再実行へ戻す復旧ツール |
| `report_execution` | 終端状態の上書きを禁止した上で、3段階着地（`applied_in_place` / `prepared_safe_artifact` / `unapplied`）または `failed`/`unknown` と実証跡を報告 |
| `cue_assess`（Phase 2 公開） | 判定モデルを呼び出す汎用評価ツール（初期はサーバー内部の非ブロッキング評価から開始） |

### 5.3 エージェント間委任時の最小引き継ぎ契約（`list_assignments` の代替）
v1 では CueLoop をジョブ配車基盤にしないため `list_assignments` は見送り、代わりに `dots → Astra / Codex` へ外部経由で委任する際に必ず渡す最小JSON契約を定義する：
```json
{
  "target_agent_id": "astra",
  "work_id": "work_123",
  "decision_id": "dec_456",
  "confirmed_state_version": 4,
  "target_ref": { "provider": "outlook", "id": "draft_789", "version": { "kind": "change_key", "value": "original-version" }, "write_guard": "expected_version" },
  "allowed_operations": ["patch_time"],
  "forbidden_operations": ["send", "replace_body"]
}
```

---

## 6. モバイルUI・UX方針

### 6.1 自動遷移する4ビュー＋控えめなヘルス表示（手動Kanbanは作らない）
```text
CueLoop          [最終Pull: 3分前 · Events: 有効]
──────────────────────────
● あなたの判断待ち       (pending)
◷ PCで確認              (deferred_to_pc)
▶ エージェント作業中     (decided → pending_pickup / leased / running)
✓ 結果が届いています     (completed / prepared_safe_artifact / unapplied)
──────────────────────────
  └ 静観・終了済み一覧（折りたたみ）
```
- ゼロ通知運用でも購読失効や Pull 停止にすぐ気付けるよう、画面上部に**最終 Pull 日時・未受領経過時間・イベント購読状態**を控えめに表示する。
- 回答後は **「回答保存済み → 未受領（PC起動待ち等） → 受領・作業中 → 完了［成果物を開く］」** を明示する。

### 6.2 カード操作の主役：「選んで、一言足す」
- すべてのカードで **選択肢タップ（仮置き）＋ 自由入力欄（スマホ標準音声入力）** を組み合わせて、動作が明記された確定ボタンで1回答として確定する。
- **スコープ選択**：既定は「今回限り（`one_off`）」。案件全体の継続前提にしたい場合のみ人間が明示チェック（`work_wide`）を入れる。
- **確定ボタン直上**に `will_change` / `will_not_touch`（外部送信なし等）を常時表示する。
- **結果画面**には「この版を残して、ここから続ける」（`parent_cue_id` 連鎖）入口を用意する。

---

## 7. 判定モデル実験枠（Clef 2 / Gemini Decision 2）と Level 7 学習

- **非ブロッキング原則**：判定モデルが遅延・障害を起こしても、カード表示と人間の回答は一切止めない。モデルの判断だけでカードを自動削除・自動承認しない。
- **共通アダプター（`DecisionModelAdapter`）による2モデル並列検証**：
  - **Clef 2（Cloudflare Workers AI `@cf/cloudflare/clef-2`）**：入力キー `state`、Free枠（10,000 Neurons/日）で実疎通済み（1回約 2.95 Neurons）。Worker内 AI Binding で完結する手軽さが強み。
  - **Gemini Decision 2（Vertex AI Decisions API `gemini-decision-2`）**：入力キー `input`、専用 GCP プロジェクト＋**Cloudflare Workers Federated Credentials（WIF / OIDC）による鍵レス接続（`env.GCP.fetch(...)`）** を実証済み（APIキー・SA秘密鍵JSONなし、Worker CPU 約 0.67ms、HTTP 200）。Google Cloud 有料サービス条件（学習不使用）＋月額クレジット適用対象（入力 USD 0.10/100万トークン・出力 USD 0）、最大256Kトークン・画像/PDF含むマルチモーダル対応が強み。
    - **WIF 最小権限 IAM（実証済み）**：専用プロジェクト上で、当該 deployed Worker の WIF principal のみに対してカスタムロール（権限は **`aiplatform.endpoints.predict` のみ**、`roles/aiplatform.user` や `serviceusage.services.use`・SA偽装権限不要）を付与する。※同権限は専用プロジェクト内の推論権限でありモデル単体限定ではない点に留意。
- **Workers からの呼び出し・デプロイ要件（実機で判明した注意点）**：
  - 非同期実行は初期実装では `ctx.waitUntil()`（レスポンス後最大30秒）で十分。
  - タイムアウト初期値は **5秒（`AbortSignal.timeout(5000)`）**、`redirect: "error"` を必須とする。
  - **必須互換フラグ**：互換日 `2026-12-22` より前では `redirect: "error"` が `TypeError` になるため、**`compatibility_flags: ["nodejs_compat", "fetch_redirect_error"]`** を P0-A から明示設定する（MCP Events の SSRF 防御にも必須）。
  - 初期の比較実験では自動再試行を抑え、`429` / `5xx` / タイムアウトも測定結果として `Assessment.error` に記録する。
  - **Wrangler デプロイ手順**：プロジェクト内で **Wrangler `4.175.0` 以上**をバージョン固定する。**`federated_credentials` は環境間で継承されない**ため使用する環境ブロックへ明記し、`wrangler deploy --dry-run` でバインディング・互換フラグを確認の上、デプロイ後に Worker ID・稼働バージョン・非公開設定を読み戻す（デプロイ直後のイベントは一時的に旧バージョンへ届く場合があるためログのバージョンIDも確認）。
- **第一実験（カード検品・Pre-flight Gate）**：
  - `create_cue` の裏でマスキング済み要約・根拠・`Work` 確定状態要約を渡し、以下の2問を1リクエストで評価して `choice` / `probabilities` / `confidence`（および分析時の `top_probability` / `margin`）を記録する：
    1. `gate_verdict`: `ask_human` / `return_for_more_info` / `likely_duplicate_or_muted`
    2. `suspected_missing_category`: `deadline` / `owner` / `scope` / `source_version` / `purpose` / `other` / `none`
- **評価指標**：カード消化枚数ではなく、**①PC復帰時に調べ直しなしでレビュー開始できたか、②二度聞き・不要な再掲が減ったか、③「触るな」を守れたか、④外出中の気掛かりが減ったか** で測る。
- **Level 7 改善サイクル**：`prepared_safe_artifact` や `unapplied`、同種の差戻しが頻出する操作（例：Outlook HTML下書きの部分パッチ）をログから特定し、そこだけ決定論的な専用ツール・スキーマ制約へ昇格させる。

---

## 8. 認証・通知・セキュリティ・移行方針

### 8.1 2サブドメイン・単一Worker構成と認証責任

| ホスト / 経路 | Cloudflare Access | アプリ側認証・防御 | 用途 |
|---|---|---|---|
| `cueloop.<domain>`<br/>`/`, `/ui/*`, `/api/human/*` | **必須（JWT検証）** | `Cf-Access-Jwt-Assertion`（署名・iss・aud検証）→ `auth_identities` → `user_id`、同一オリジン＋CSRF対策 | 人間のモバイルUI・判断確定 |
| `cueloop-mcp.<domain>`<br/>`/oauth/authorize` | **必須**（または UI 側の認証済み同意画面へ安全引き渡し） | ログイン済み `user_id` で OAuth 同意を発行 | ChatGPT カスタムコネクタ初回認可 |
| `cueloop-mcp.<domain>`<br/>`/.well-known/*`, `/oauth/token`, `/oauth/register` | バイパス | OAuth 2.1（PKCE・DCR/CIMD・KV保存） | OAuth メタデータ検出・トークン交換 |
| `cueloop-mcp.<domain>`<br/>`/mcp` | バイパス | **`cl_pat_` プレフィックスで最初に分岐**：`cl_pat_` → D1静的Bearerハッシュ検証／それ以外 → OAuth 2.1 トークン検証 | エージェント共通 MCP エンドポイント |

- **ドメイン保護**：`workers.dev` と Preview URL は無効化し、上記2ホスト以外の `Host` ヘッダーはすべて拒否する。
- **既存 Access アプリとの独立性**：Passkey を追加する際は既存 Access アプリへ影響させないよう、CueLoop 用 Access アプリで許可 IdP を明示指定する。
- **Workers Free CPU 10ms 制限の監視**：OAuth・JWT検証・MCP SDK・Zod 検証が重なる経路は P0-A/B で CPU 時間を実測し、余裕がなければ Workers Paid（USD 5/月）へ切り替える。
- **全照合の認可原則**：OAuth の `client_id` だけでは認可しない。すべての MCP 呼び出しで **認証済み `user_id` × `agent_id` × 許可 `scopes` × `Work.owner_user_id`** を照合する。
- **人間の初期ログインと移行**：
  - 初期は個人 Cloudflare アカウントの Access（Email OTP ＋ Passkey）で開始する（両有効化が自動的に二要素認証にならない点を含め、ログイン要件と復旧経路を `P0-B` で実機確認）。
  - 将来の会社 Cloudflare アカウント＋Entra ID（Generic OIDC・最小スコープ `openid profile email`）移行時は、**Cloudflare アカウントが変わると Access JWT の `sub` も変わる**ため、内部 `user_id` を維持した本人確認付きの `auth_identities` 再紐付け手順と、データ Export/Import・認証情報再発行の分離手順を用意する。

### 8.2 通知ポリシー（CueLoop ゼロ通知・エージェント側へ一本化）
- 二重リマインドによる認知ノイズを防ぐため、**CueLoop 自体は人間へ直接通知（Web Push・メール・Teams等）を送らない**。
- 初期は **`decision.created`** イベントを Outbox 経由で `dots` 側へ渡し（将来 `decision.pickup_overdue` 等を拡張）、人間への声かけはエージェント側へ一本化する。

### 8.3 データ境界・保持・削除管理
- 実業務データを個人 Cloudflare 環境へ載せる前に、機密度基準に加えて社内利用規程を確認する。初期は試験参加者情報・個人情報・契約原文を含まない社内日程・確認依頼・構成検討に限定する。
- 情報管理・保持期間・削除手順の対象には、D1 本文だけでなく **Workers ログ、Outbox / Webhook ペイロード、判定モデル入力、`copyable_patch`** も明示的に含める。

---

## 9. 段階計画と Phase 0 独立合格ゲート

### 9.1 最初から必須のもの vs 段階投入の切り分け

| 最初から必須（Phase 0〜1） | Phase 0 で実機検証 | Phase 2 へ回す |
|---|---|---|
| `Work` の識別（`ensure_work`）・所有権 | 2サブドメイン＋Access＋OAuth 2.1（KV含む）と `cl_pat_` 共存 | `Assessment` の多軸評価・マルチモーダル入力 |
| `Cue` の版履歴・部分 UNIQUE INDEX・`write_guard` | MCP Events 最小ハンドラー＆`dots` 直接購読・再起動 | 汎用 `cue_assess` MCP 公開 |
| `Decision` の不変性・失効・排他受領（lease） | Workers Free CPU 10ms 収束・ack 直後クラッシュ復旧 | `list_assignments`・本格エージェント間委任UI |
| 全書き込みの冪等性・D1条件付きバッチ | `dots` 側での `ack_decision`/`report_execution` 無人実行可否 | Level 7 自動分析・専用パッチツール |
| `confirmed_state_version`・`target_ref.version` | Passkey/Email OTP のログイン要件とセッション切れ | 会社アカウント・Entra移行・チーム展開 |
| `unknown` 復旧経路・Transactional Outbox | Clef 2 vs Gemini Decision 2 の日本語カード品質比較 | — |

### 9.2 Phase 0：推奨着手順と独立合格ゲート（P0-A〜D）
**P0-C や P0-D に制約が出ても、コア（P0-A/B）の開発を止めない構成にする。**

1. **P0-A（最小コア往復・最優先着手）**：静的 Bearer（`cl_pat_`）＋ D1 ＋ Pull で、`ensure_work` → `create_cue` → 仮UI回答 → `ack_decision`（排他受領）→ `report_execution` が成立し、D1競合・重複・静観ガードと CPU 時間が確認できる。
2. **P0-C前段（MCP Events 最小ハンドラー独立検証）**：`createMcpHandler` 上で `events` capability・3メソッド（`events/list`, `events/subscribe`, `events/unsubscribe`）・署名challenge を独立検証する。
3. **P0-B（本番認証・2サブドメイン構成）**：`cueloop.<domain>`（Access・Passkey/OTP）＋ `cueloop-mcp.<domain>`（OAuth 2.1 + KV + `cl_pat_`）で P0-A と同じ循環が成立する。
4. **P0-C本段（ChatGPT Business / `dots` 実機購読）**：Portal 非経由で独自 MCP を接続し、`decision.created` 受信 → `dots` 起床 → `get_work_context` 文脈復元 → `ack_decision` / `report_execution` の無人実行可否までを実測する。
5. **P0-D（Worker実機での判定モデル比較：Clef 2 vs Gemini Decision 2）**：WIF 鍵レス疎通は実証済み（残件は請求明細でのクレジット実充当確認）。同一 Worker 上で曖昧ケースを含む日本語テストカードに対する両モデルの分類精度・`top_probability`/`margin`・レイテンシを比較する。

### 9.3 P0-A 最小実装プラン（着手用ブループリント）
- **ディレクトリ構成**：
  ```text
  13_CueLoop/
  ├── docs/
  ├── migrations/
  │   ├── 0001_core.sql
  │   └── 0002_outbox.sql
  ├── src/
  │   ├── index.ts
  │   ├── auth/pat.ts
  │   ├── core/ (work.ts, cue.ts, decision.ts, execution.ts, guards.ts)
  │   ├── db/
  │   ├── mcp/
  │   └── ui/
  ├── test/
  ├── wrangler.example.jsonc
  ├── package.json
  └── .gitignore
  ```
- **段階投入 D1 テーブル**：
  - **P0-A**：`users`, `agent_clients`, `agent_tokens`, `works`, `work_agent_notes`, `cues`, `cue_revisions`, `decisions`, `executions`, `idempotency_receipts`（仮UIの人間認証はローカル限定とし、エージェント用PATでは人間判断を確定不可とする）
  - **P0-A後半〜C**：`event_subscriptions`, `event_outbox`
  - **P0-B**：`auth_identities`
  - **P0-D**：`assessments`
- **P0-A 必須テスト（ローカル SQLite 単体テスト ＋ Workers D1 binding 結合テスト双方）**：
  1. 正常往復（`ensure_work` → `create_cue` → 人間回答 → Pull → `ack_decision` → `report_execution`）
  2. 同時 Cue 登録（未解決カードは1枚だけ）
  3. 同時 ack（2エージェントのうち1つだけ成功）
  4. 回答差し替え vs ack（排他的に片方だけ成功、孤立 `Execution` なし、`work_wide` 効果も正しく再計算）
  5. 冪等リトライ（同一キー・同一内容で副作用増えず、異なる内容は拒否）
  6. 静観・別経路完了（新規・改訂を両方ブロック、`delivery_status='not_required'` でPull対象外）
  7. 版鮮度（旧 Cue 版・旧 Work 版を拒否し、`work_wide` 自身の受領は `effective_confirmed_state_version` で成功）
  8. クラッシュ復旧（リース期限切れ後は `needs_reconciliation` に隔離し通常 `ack` での無条件再実行を禁止、終端状態の上書き禁止）
  9. 認可境界（他ユーザー・他エージェントの操作拒否、PAT での人間判断拒否）
  10. CPU 実測（Workers Free 10ms 制限に対する余裕を確認）

### 9.4 Phase 1：第1号の受け入れシナリオ（2週間ドッグフーディング）
以下4本が「既存チャットだけの運用より楽で、壊さない」ことを実業務で検証する：
1. **既存 Linear タスクへの部分パッチ・子タスク化（`applied_in_place` 最有力事例）**：`save_issue` の部分パッチを活用し、重複作成せずに安全反映。
2. **既存 Outlook 下書きの限定修正（`prepared_safe_artifact` 事例）**：`changeKey`（`expected_version`）で版照合しつつ、書式・署名を壊す本文置換はせずコピー増殖なしの差分提示（または署名保持 `prepend`）で安全着地。
3. **静観・担当外の再掲抑制**：`WORK_MUTED` が翌朝のリマインドを確実に止める。
4. **既存案件の追加依頼 → 差分・未確認の仮定をカード化 → 外出先から音声で前提・目的を軌道修正 → PCに戻ったら調べ直しなしでレビュー開始**。
