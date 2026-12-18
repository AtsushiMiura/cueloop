import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { runtime } from './support.ts';
import { demo } from './demo.ts';
test('local mobile Inbox selects, annotates, submits and replaces a decision', async (t) => {
  const a = await runtime();
  t.after(() => a.close());
  const c = await demo(a);
  const url = String(await a.mf.ready);
  const res = await fetch(url);
  assert.equal(res.status, 200);
  const dom = new JSDOM(await res.text(), {
    url,
    runScripts: 'dangerously',
    beforeParse(w) {
      w.fetch = (path, opts) =>
        fetch(new URL(path, url), {
          ...opts,
          headers: { ...opts.headers, Origin: new URL(url).origin },
        });
    },
  });
  t.after(() => dom.window.close());
  const $ = (s) => dom.window.document.querySelector(s);
  async function until(predicate) {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail($('#msg').textContent || 'UI timeout');
  }
  $('#pin').value = a.pin;
  $('#login button').click();
  await until(() => $('article'));
  $('article button').click();
  $('textarea').value = '所属別に整理';
  $('article .primary').click();
  await until(() => $('article .primary')?.textContent.includes('差し替え'));
  const pending = async () =>
    (await a.rpc('tools/call', { name: 'list_pending_decisions', arguments: {} })).result
      .structuredContent.pending;
  const [p] = await pending();
  assert.equal(p.cue_id, c.cue_id);
  assert.equal(p.instruction, '所属別に整理');
  assert.equal(p.selected_option_id, 'all');
  $('select').value = 'cancel';
  $('article .primary').click();
  await until(() => !$('article .primary'));
  assert.deepEqual(await pending(), []);
});
