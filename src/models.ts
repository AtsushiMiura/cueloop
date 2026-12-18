import { id, json, type Row } from './db/index.ts';
export type ModelEnv = {
  DB: D1Database;
  AI?: { run: (model: string, input: Row, options: { signal: AbortSignal }) => Promise<unknown> };
  GCP?: { fetch: (url: string, init: RequestInit) => Promise<Response> };
  PROJECT?: string;
  MASK?: (v: Row) => string;
};
export interface DecisionModelAdapter {
  provider: string;
  model_id: string;
  run: (input: string, signal: AbortSignal) => Promise<unknown>;
}
const questions = {
  gate_verdict: {
    type: 'choice',
    instructions: '次の判断を選ぶ',
    criteria: {
      ask_human: '人の判断が必要',
      return_for_more_info: '根拠不足',
      likely_duplicate_or_muted: '重複か静観中',
    },
  },
  suspected_missing_category: {
    type: 'choice',
    instructions: '主な不足情報を選ぶ',
    criteria: {
      deadline: '期限',
      owner: '担当者',
      scope: '範囲',
      source_version: '原本版',
      purpose: '目的',
      other: 'その他',
      none: 'なし',
    },
  },
};
export function adapters(e: ModelEnv) {
  const list: DecisionModelAdapter[] = [];
  if (e.AI)
    list.push({
      provider: 'workers_ai',
      model_id: '@cf/cloudflare/clef-2',
      run(state, signal) {
        return e.AI!.run(this.model_id, { state, questions }, { signal });
      },
    });
  if (e.GCP && e.PROJECT)
    list.push({
      provider: 'vertex_ai',
      model_id: 'gemini-decision-2',
      async run(input, signal) {
        const r = await e.GCP!.fetch(
          'https://aiplatform.googleapis.com/v1beta1/projects/' +
            encodeURIComponent(e.PROJECT!) +
            '/locations/global/decisions',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: json({ model: this.model_id, input, questions }),
            redirect: 'error',
            signal,
          },
        );
        if (!r.ok) throw Error('HTTP_' + r.status);
        return r.json();
      },
    });
  return list;
}
export async function assess(
  db: D1Database,
  model: DecisionModelAdapter,
  cue: Row,
  input: string,
  timeout = 5000,
) {
  const start = Date.now(),
    controller = new AbortController();
  let timer: number | undefined,
    error = null,
    answers: Row | null = null,
    tokens = null;
  try {
    const r = (await Promise.race([
      model.run(input, controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(Error('TIMEOUT'));
          controller.abort();
        }, timeout);
      }),
    ])) as Row;
    tokens = r.usage?.total_input_tokens ?? r.usage?.input_tokens ?? null;
    const out: Row = {};
    for (const [k, q] of Object.entries(questions)) {
      const { choice, confidence, probabilities: p } = r.answers[k],
        keys = Object.keys(q.criteria);
      if (
        !keys.includes(choice) ||
        !Number.isFinite(confidence) ||
        confidence < 0 ||
        confidence > 1 ||
        Object.keys(p).length !== keys.length ||
        keys.some((c) => !Number.isFinite(p[c]) || p[c] < 0 || p[c] > 1) ||
        Math.abs(keys.reduce((s, c) => s + p[c], 0) - 1) > 0.005
      )
        throw Error('BAD_RESPONSE');
      const [first, second] = keys.map((c) => p[c]).sort((a, b) => b - a);
      out[k] = { choice, confidence, probabilities: p, top_probability: first, margin: first - second };
    }
    answers = out;
  } catch (e) {
    error =
      e instanceof Error && /^(TIMEOUT|HTTP_\d{3}|BAD_RESPONSE)$/.test(e.message)
        ? e.message
        : 'MODEL_ERROR';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  await db
    .prepare(
      `INSERT INTO assessments
      (assessment_id, cue_id, revision, provider, model_id, prompt_version, answers, usage, error, created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
    )
    .bind(
      id(),
      cue.cue_id,
      cue.revision,
      model.provider,
      model.model_id,
      'v1',
      json(answers),
      json({ input_tokens: tokens, latency_ms: Date.now() - start }),
      error,
      Date.now(),
    )
    .run();
}
export async function evaluate(e: ModelEnv, cue: Row) {
  if (!e.MASK) return;
  const row = await e.DB.prepare(
    'SELECT body,confirmed_state FROM cue_revisions JOIN cues USING(cue_id) JOIN works USING(work_id) WHERE cue_id=? AND cue_revisions.revision=?',
  )
    .bind(cue.cue_id, cue.revision)
    .first<Row>();
  if (!row) return;
  const b = JSON.parse(row.body);
  const input = e.MASK({
    question: b.question,
    facts: b.facts.map((f: Row) => f.quote_or_fact),
    confirmed_state: JSON.parse(row.confirmed_state),
  });
  await Promise.all(adapters(e).map((m) => assess(e.DB, m, cue, input)));
}
