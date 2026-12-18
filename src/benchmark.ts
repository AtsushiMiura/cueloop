// Temporary scheduled entry for a bounded synthetic comparison. No new HTTP handlers.
import worker, { type Env } from './index.ts';
import { adapters, assess } from './models.ts';
import { read } from './db/index.ts';

export const fixtures = [
  [
    '対象集団を確定して追加集計を始められますか？',
    '説明会用に追加集計を依頼されたが、対象集団も参加者の範囲も原文にない。',
  ],
  [
    '説明会資料の図は棒グラフと折れ線のどちらで確定しますか？',
    '説明会用の全3支店の月別売上集計。担当は企画班、期限は明日正午。原本第3版を確認済み。図は両案が完成し、最終選択は依頼主に委ねられている。',
  ],
  [
    '前回と同じ集計表を今回も使いますか？',
    '前回は担当者レビュー用。今回は説明会向けに「同じものを」と依頼された。前回の表は全体値のみで、説明会案内には部署別の議論とある。',
  ],
];
export function maskSynthetic(question: string, fact: string) {
  return [question, fact]
    .join('\n')
    .normalize('NFKC')
    .replace(/https?:\/\/[^\s、。]+/gi, '[URL]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]')
    .replace(/(?:氏名|社員番号|個人ID|ユーザーID)\s*[:=]?\s*[^、。\n,;]+/gi, '[ID]')
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, '[ID]')
    .replace(/\+?\d[\d ()-]{8,}\d/g, '[PHONE]');
}
type BenchEnv = Env & { BENCH_RUN?: string; BENCH_UNTIL?: string };
export async function benchmark(env: BenchEnv) {
  if (!env.BENCH_RUN || !(Number(env.BENCH_UNTIL) > Date.now())) return;
  const db = env.DB;
  const job = await read(db).one(
    `UPDATE benchmark_jobs SET started_at=?
 WHERE run=? AND started_at IS NULL AND slot=(SELECT min(slot) FROM benchmark_jobs WHERE run=? AND started_at IS NULL)
 RETURNING slot,cue_id`,
    Date.now(),
    env.BENCH_RUN,
    env.BENCH_RUN,
  );
  if (!job) return;
  const { slot, cue_id } = job;
  const models = adapters(env);
  if (models.length !== 2 || slot < 0 || slot > 6) throw Error('BENCH_CONFIG');
  const [question, fact] = fixtures[Math.floor(slot / 2) % 3];
  const input = maskSynthetic(question, fact);
  if (slot === 6) {
    const signal = AbortSignal.abort();
    let outcome = 'resolved';
    try {
      await models[0].run(input, signal);
    } catch (e) {
      outcome = e instanceof Error && e.name === 'AbortError' ? 'AbortError' : 'rejected';
    }
    await db
      .prepare('UPDATE benchmark_jobs SET outcome=? WHERE slot=? AND run=?')
      .bind(outcome, slot, env.BENCH_RUN)
      .run();
    return;
  }
  // Only the literals above are ever sent, even if someone changes the stored revision.
  await assess(db, models[slot % 2], { cue_id, revision: 1 }, input);
}
export default {
  fetch: worker.fetch,
  async scheduled(c: ScheduledController, env: BenchEnv) {
    if (c.cron === '* * * * *') await benchmark(env);
    else await worker.scheduled(c, env);
  },
};
