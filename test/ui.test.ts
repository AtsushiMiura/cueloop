import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { runtime } from './support.ts';
import { demo } from './demo.ts';
async function openInbox(t) {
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
  const pending = async () =>
    (await a.rpc('tools/call', { name: 'list_pending_decisions', arguments: {} })).result
      .structuredContent.pending;
  return { a, c, $, until, pending };
}
test('local mobile Inbox selects, annotates, submits and replaces a decision', async (t) => {
  const { c, $, until, pending } = await openInbox(t);
  $('article button').click();
  $('textarea').value = '所属別に整理';
  $('article .primary').click();
  await until(() => $('article .primary')?.textContent.includes('差し替え'));
  const [p] = await pending();
  assert.equal(p.cue_id, c.cue_id);
  assert.equal(p.instruction, '所属別に整理');
  assert.equal(p.selected_option_id, 'all');
  $('select').value = 'cancel';
  $('article .primary').click();
  await until(() => !$('article .primary'));
  assert.deepEqual(await pending(), []);
});

test('mobile decisions expose consistent execute flags in MCP Pull and context', async (t) => {
  const { a, c, $, until, pending } = await openInbox(t);
  for (const action of ['proceed', 'steer', 'cancel']) {
    const button = $('article .primary');
    $('select').value = action;
    $('select').onchange();
    if (action === 'steer') $('textarea').value = '所属別に変更';
    button.click();
    await until(() => !button.isConnected);
    const { result } = await a.rpc('tools/call', {
      name: 'get_work_context',
      arguments: { work_id: c.work_id },
    });
    const active = result.structuredContent.decisions.filter((d) => d.validity === 'active');
    assert.equal(active.length, 1);
    assert.equal(active[0].action_type, action);
    assert.equal(active[0].execute, action !== 'cancel', action);
    const rows = await pending();
    if (action === 'cancel') assert.deepEqual(rows, []);
    else {
      assert.equal(rows.length, 1);
      assert.equal(rows[0].decision_id, active[0].decision_id);
      assert.equal(rows[0].execute, true);
    }
  }
});
