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
  });
  const c = await tool('create_cue', {
    ...w,
    question: '説明会用に集計する対象を決めてください',
    facts: [
      {
        fact_type: 'quote',
        quote_or_fact: '説明会で紹介するため、参加者数の内訳を追加してください。',
        source_id_or_url: 'example-1',
        source_label: '架空の依頼',
        observed_at: '2026-01-01T00:00:00Z',
      },
    ],
    will_change: ['集計表の下書き'],
    will_not_touch: ['原本、外部への送信'],
    allowed_operations: ['prepare_summary'],
    forbidden_operations: ['send'],
    options: [
      { id: 'all', label: '全参加者', action_verb: '集計' },
      { id: 'new', label: '初参加者のみ', action_verb: '集計' },
    ],
  });
  return { ...c, ...w };
}
