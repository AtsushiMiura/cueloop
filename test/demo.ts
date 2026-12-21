export async function demo(app) {
  const tool = async (name, args) => {
    const r = await app.rpc('tools/call', {
      name,
      arguments: { ...args, idempotency_key: crypto.randomUUID() },
    });
    if (!r.result || r.result.isError) throw Error('Demo setup failed');
    return r.result.structuredContent;
  };
  const w = await tool('ensure_work', {
    title: 'サンプル ・ 春の説明会',
    dedup_key: crypto.randomUUID(),
    external_ref: {
      provider: 'tracker',
      id: 'TASK-101',
      title: 'TASK-101 春の説明会準備',
      url: 'https://tracker.example.test/issue/TASK-101',
    },
  });
  const c = await tool('create_cue', {
    ...w,
    presentation_mode: 'framed_proposal',
    question: '説明会向け集計の範囲と、タスクへの反映方針を確定しますか？',
    proposal_summary:
      '全参加者ベースの内訳で集計下書きを作り、TASK-101 に進捗と次期日（12/23）を追記する案を推奨します。',
    facts: [
      {
        fact_type: 'quote',
        quote_or_fact: '説明会で紹介するため、参加者数の内訳を追加してください。',
        source_id_or_url: 'https://mail.example.test/messages/example-1',
        source_label: '架空の依頼メール',
        observed_at: '2026-01-01T09:00:00+09:00',
      },
    ],
    diff_summary: '前回は総数のみの予定でしたが、説明会向けに内訳と期日管理が必要になりました。',
    unverified_assumptions: ['初参加者のみの別表が必要かは未確認'],
    expires_at: '2099-01-05T15:00:00+09:00',
    target_ref: {
      provider: 'tracker',
      id: 'TASK-101',
      label: 'TASK-101 春の説明会準備',
      url: 'https://tracker.example.test/issue/TASK-101',
      version: { kind: 'updated_at', value: '2026-01-01T09:00:00Z' },
      write_guard: 'read_compare',
    },
    will_change: ['TASK-101 の説明欄に確定方針と12/23期限を追記する'],
    will_not_touch: ['原本スプレッドシート、外部へのメール送信'],
    allowed_operations: ['patch_issue'],
    forbidden_operations: ['send', 'overwrite_original'],
    options: [
      {
        id: 'all',
        label: '全参加者で集計＋期日追記',
        action_verb: '反映する',
        is_recommended: true,
        effect: 'TASK-101 に「全参加者内訳で作成（12/23締切）」を追記し、集計下書きを作成します。',
        draft_preview: '【確定方針】全参加者の所属別内訳で説明会資料を作成\n【次マイルストーン】12/23 17:00 下書きレビュー',
      },
      {
        id: 'new',
        label: '初参加者のみに絞る',
        action_verb: '反映する',
        effect: 'TASK-101 に「初参加者のみ集計」と追記し、全参加者集計はスキップします。',
        draft_preview: '【確定方針】初参加者のみを対象に内訳を作成（リピーター除外）',
      },
    ],
  });
  return { ...c, ...w };
}
