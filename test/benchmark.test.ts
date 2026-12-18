import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtime } from './support.ts';
import { read } from '../src/db/index.ts';
import { readFileSync } from 'node:fs';
test('bounded synthetic benchmark and pre-aborted signal', async (t) => {
  const app = await runtime({}, 'test/bench-worker.ts');
  t.after(() => app.close());
  const db = app.db;
  await db.prepare(readFileSync('test/bench-jobs.sql.txt', 'utf8')).run();
  for (let slot = 0; slot <= 6; slot++)
    await db
      .prepare("INSERT INTO benchmark_jobs(run,slot,cue_id) VALUES('fixture',?,?)")
      .bind(slot, 'fixture' + Math.floor(slot / 2))
      .run();
  for (let i = 0; i < 3; i++) {
    const k = 'fixture' + i;
    await db
      .prepare(
        "INSERT INTO works(work_id,owner_user_id,title,dedup_key,confirmed_state) VALUES(?,'owner','fake',?,'{}')",
      )
      .bind(k, k)
      .run();
    await db
      .prepare(
        "INSERT INTO cues(cue_id,work_id,revision,status,agent_id) VALUES(?,?,1,'cancelled','alpha')",
      )
      .bind(k, k)
      .run();
    await db.prepare("INSERT INTO cue_revisions VALUES(?,1,0,'{}',1)").bind(k).run();
  }
  const worker = await app.mf.getWorker();
  for (let i = 0; i < 8; i++)
    assert.equal((await worker.scheduled({ cron: '* * * * *' })).outcome, 'ok');
  const { all, one } = read(db);
  assert.equal((await all('SELECT 1 FROM assessments WHERE error IS NULL')).length, 6);
  assert.equal((await one('SELECT outcome FROM benchmark_jobs WHERE slot=6')).outcome, 'AbortError');
});
