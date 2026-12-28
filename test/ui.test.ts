import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { runtime } from './support.ts';
import { demo } from './demo.ts';

async function openInbox(t, setup = demo, access = false) {
  const a = await runtime();
  t.after(() => a.close());
  const c = setup ? await setup(a) : null;
  const url = String(await a.mf.ready);
  const res = await fetch(url);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy') || '';
  const html = await res.text();
  const dom = new JSDOM(access ? html.replace(/<form id="login">.*?<\/form>/s, '') : html, {
    url,
    runScripts: 'dangerously',
    beforeParse(w) {
      w.fetch = (path, opts) =>
        fetch(new URL(path, url), {
          ...opts,
          headers: { ...opts.headers, Origin: new URL(url).origin, ...(access && { 'X-Human-Pin': a.pin }) },
        });
    },
  });
  t.after(() => dom.window.close());
  const $ = (s) => dom.window.document.querySelector(s);
  const $$ = (s) => [...dom.window.document.querySelectorAll(s)];
  async function until(predicate) {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail($('#msg').textContent || 'UI timeout');
  }
  if (!access) {
    $('#pin').value = a.pin;
    $('#login button').click();
  }
  if (c) await until(() => $('article'));
  else await until(() => $('nav button'));
  const pending = async () =>
    (await a.rpc('tools/call', { name: 'list_pending_decisions', arguments: {} })).result
      .structuredContent.pending;
  const tool = async (name, args) =>
    (
      await a.rpc('tools/call', {
        name,
        arguments: { ...args, idempotency_key: crypto.randomUUID() },
      })
    ).result;
  return { a, c, $, $$, until, pending, tool, csp, window: dom.window };
}

test('Access expiry offers same-site login without replaying a decision or losing input', async (t) => {
  const { $, until, window } = await openInbox(t, demo, true);
  const original = window.fetch;
  const requests = [];
  window.fetch = async (_, opts) => {
    requests.push([opts.method, opts.redirect]);
    return { type: 'opaqueredirect' };
  };
  $('textarea').value = '送信内容';
  $('textarea').oninput();
  $('article .primary').click();
  await until(() => $('#msg a'));
  assert.deepEqual(requests, [['POST', 'manual']]);
  assert.equal($('#msg a').href, window.location.origin + '/');
  assert.equal($('#msg a').target, '_blank');
  assert.match($('#msg').textContent, /再送する前に/);
  assert.equal($('textarea').value, '送信内容');

  for (const response of [
    new Response(null, { status: 401 }),
    new Response('login', { headers: { 'Content-Type': 'text/html' } }),
    null,
  ]) {
    window.fetch = async () => {
      if (!response) throw new TypeError('Failed to fetch');
      return response;
    };
    const old = $('#msg a');
    $('#refresh').click();
    await until(() => $('#msg a') && $('#msg a') !== old);
    assert.match($('#msg').textContent, response ? /有効期限/ : /接続を確認/);
  }
  window.fetch = original;
  $('#refresh').click();
  await until(() => !$('#msg').textContent);
});

test('refreshed Inbox enforces hash CSP, shows host links, previews work_wide, and preserves deselected option on replace (B1)', async (t) => {
  const { c, $, until, pending, csp } = await openInbox(t);
  assert.match(csp, /script-src 'sha256-[A-Za-z0-9+/=]+'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/);

  // Recommended option is preselected; external links display actual hostname
  const recommended = $('article .opt-card[data-option-id="all"]');
  assert.equal(recommended.getAttribute('aria-pressed'), 'true');
  const destLink = $('article a.chip-dest');
  assert.equal(destLink.getAttribute('href'), 'https://tracker.example.test/issue/TASK-101');
  assert.match(destLink.textContent, /\(tracker\.example\.test\)/);

  // B1: Deselect recommended option, submit free-form steer, then replace with edited note
  recommended.click();
  assert.equal(recommended.getAttribute('aria-pressed'), 'false');
  const note = $('textarea');
  note.value = '自由方針で進める';
  note.oninput();

  // Impr 3: work_wide checkbox shows before/after preview
  const wide = $('article .wide-toggle input');
  wide.checked = true;
  wide.onchange();
  assert.equal($('article .wide-preview').hidden, false);
  assert.match($('article .wide-preview').textContent, /現在：（未設定）/);
  assert.match($('article .wide-preview').textContent, /更新後：自由方針で進める/);
  wide.checked = false;
  wide.onchange();

  $('article .primary').click();
  await until(() => $('article .primary')?.textContent.includes('差し替え'));
  let [p] = await pending();
  assert.equal(p.action_type, 'steer');
  assert.equal(p.selected_option_id, undefined);
  assert.equal(p.instruction, '自由方針で進める');

  // Recommended option must NOT resurrect on replacement
  assert.equal($('article .opt-card[data-option-id="all"]').getAttribute('aria-pressed'), 'false');
  const replaceNote = $('textarea');
  replaceNote.value = '自由方針を微調整';
  replaceNote.oninput();
  $('article .primary').click();
  await until(() => $('article .decision-summary')?.textContent.includes('自由方針を微調整'));
  [p] = await pending();
  assert.equal(p.selected_option_id, undefined);
  assert.equal(p.instruction, '自由方針を微調整');
  assert.equal(p.cue_id, c.cue_id);
});

test('defer_to_pc preserves option and note on same revision and shows read-only prior note after revision (B2)', async (t) => {
  const { c, $, $$, until, tool } = await openInbox(t);
  // Select non-recommended option + enter note, then defer to PC
  $('article .opt-card[data-option-id="new"]').click();
  $('textarea').value = '先方確認を先行する';
  $('textarea').oninput();
  $('article button[data-action="defer_to_pc"]').click();
  await until(() => $$('nav button')[1]?.getAttribute('aria-pressed') === 'true');

  // Same revision restores both choice and note
  assert.equal($('article .opt-card[data-option-id="new"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('textarea').value, '先方確認を先行する');
  assert.match($('article .decision-summary').textContent, /先方確認を先行する/);

  // Revise cue -> returns to pending with read-only prior note (not auto-applied to textarea)
  const rev = await tool('revise_cue', {
    work_id: c.work_id,
    cue_id: c.cue_id,
    revision: c.revision,
    confirmed_state_version: c.confirmed_state_version,
    question: '前提更新後の方針を確認しますか？',
    facts: [
      {
        fact_type: 'quote',
        quote_or_fact: '日程が前倒しされました。',
        source_id_or_url: 'https://mail.example.test/messages/example-2',
        source_label: '追加連絡',
        observed_at: '2026-01-02T09:00:00+09:00',
      },
    ],
    will_change: ['TASK-101 に更新方針を追記'],
    will_not_touch: ['原本'],
    allowed_operations: [],
    forbidden_operations: ['send'],
    options: [
      { id: 'all', label: '全参加者で進める', action_verb: '反映する', is_recommended: true },
      { id: 'new', label: '初参加者のみ', action_verb: '反映する' },
    ],
  });
  assert.equal(rev.isError, false);
  $('#refresh').click();
  await until(() => $$('nav button')[0]?.textContent.includes('判断待ち 1'));
  $$('nav button')[0].click();
  await until(() => $('article .prior-ref'));
  assert.match($('article .prior-ref').textContent, /先方確認を先行する/);
  assert.equal($('textarea').value, '');
  assert.equal($('article .opt-card[data-option-id="all"]').getAttribute('aria-pressed'), 'true');
});

test('reconciled execution displays reconciled evidence, copyable_patch, and badge in Results tab (B3)', async (t) => {
  const { a, $, $$, until, pending } = await openInbox(t);
  $('article .primary').click();
  await until(() => $('article .primary')?.textContent.includes('差し替え'));
  const [p] = await pending();
  const ack = (
    await a.rpc('tools/call', {
      name: 'ack_decision',
      arguments: {
        idempotency_key: crypto.randomUUID(),
        decision_id: p.decision_id,
        confirmed_state_version: p.effective_confirmed_state_version,
        ack_summary: '確認文案を準備する',
      },
    })
  ).result.structuredContent;
  await a.rpc('tools/call', {
    name: 'report_execution',
    arguments: {
      idempotency_key: crypto.randomUUID(),
      decision_id: p.decision_id,
      execution_id: ack.execution_id,
      status: 'unknown',
      evidence: {
        applied_changes: [],
        untouched_verified: ['原本'],
        artifact_refs: [],
        note: '通信断のため結果不明',
      },
    },
  });
  const rec = await a.rpc('tools/call', {
    name: 'reconcile_execution',
    arguments: {
      idempotency_key: crypto.randomUUID(),
      decision_id: p.decision_id,
      execution_id: ack.execution_id,
      resolution: 'prepared_safe_artifact',
      evidence: {
        applied_changes: ['確定文案を作成'],
        untouched_verified: ['原本', '自動投稿なし'],
        artifact_refs: [{ label: '社内ルーム', url: 'https://chat.example.test/room/1' }],
        copyable_patch: 'To 担当者様 確認をお願いします。',
        note: '外部照合のうえ確定文案を保存しました。',
      },
    },
  });
  assert.equal(rec.result.isError, false);
  $('#refresh').click();
  await until(() => $$('nav button')[3]?.textContent.includes('結果 1'));
  $$('nav button')[3].click();
  await until(() => $('.result-box'));
  assert.match($('.result-box').textContent, /照合により確定/);
  assert.match($('.result-box').textContent, /外部照合のうえ確定文案を保存しました/);
  assert.match($('.patch-body').textContent, /To 担当者様 確認をお願いします/);
  assert.ok($('.result-box a[href="https://chat.example.test/room/1"]'));
});

test('target_ref never falls back to external_ref URL, rejects credentialed URLs, and evidence_first renders facts before question (B4, Impr 5)', async (t) => {
  const { $ } = await openInbox(t, async (app) => {
    const call = async (name, args) =>
      (
        await app.rpc('tools/call', {
          name,
          arguments: { ...args, idempotency_key: crypto.randomUUID() },
        })
      ).result.structuredContent;
    const w = await call('ensure_work', {
      title: '別ターゲット検証',
      external_ref: {
        provider: 'tracker',
        id: 'TASK-9',
        title: 'TASK-9',
        url: 'https://tracker.example.test/issue/TASK-9',
      },
    });
    return call('create_cue', {
      ...w,
      presentation_mode: 'evidence_first',
      question: '前提変更後の構成で進めますか？',
      proposal_summary: '説明会向けの要点へ組み替える案を推奨します。',
      facts: [
        {
          fact_type: 'quote',
          quote_or_fact: '対象者が役員会に変更されました。',
          source_id_or_url: 'https://user:secret@mail.example.test/private',
          source_label: '認証付きURLのテスト',
          observed_at: '2026-01-01T09:00:00+09:00',
        },
      ],
      target_ref: {
        provider: 'mail',
        id: 'draft-1',
        label: '返信下書き（URLなし）',
        write_guard: 'none',
      },
      will_change: ['返信下書き案を準備'],
      will_not_touch: ['メール実送信'],
      allowed_operations: ['prepare_draft'],
      forbidden_operations: ['send'],
    });
  });

  // B4: external_ref link is separate; target_ref without URL is a non-link span
  const workLink = $('article a[href="https://tracker.example.test/issue/TASK-9"]');
  assert.ok(workLink);
  assert.match(workLink.textContent, /案件: TASK-9/);
  const destEl = $('article .chip-dest');
  assert.equal(destEl.tagName, 'SPAN');
  assert.equal(destEl.textContent, '反映先: 返信下書き（URLなし）');

  // Credentialed URL must not render as an anchor
  assert.equal($('article .fact-card a'), null);

  // Impr 5: evidence_first renders provenance before h2 and proposal_summary
  const children = [...$('article').children];
  const provIdx = children.findIndex((n) => n.classList.contains('provenance'));
  const h2Idx = children.findIndex((n) => n.tagName === 'H2');
  const propIdx = children.findIndex((n) => n.classList.contains('proposal-box'));
  assert.ok(provIdx >= 0 && h2Idx > provIdx && propIdx > h2Idx);
});

test('expired cues block execution in UI and core, and stale pending_pickup leaves Working tab (Impr 1, Impr 2, Impr 4)', async (t) => {
  const { a, $, $$, until, tool } = await openInbox(t, async (app) => {
    const call = async (name, args) =>
      (
        await app.rpc('tools/call', {
          name,
          arguments: { ...args, idempotency_key: crypto.randomUUID() },
        })
      ).result.structuredContent;
    const w = await call('ensure_work', { title: '期限切れ検証', dedup_key: crypto.randomUUID() });
    const c = await call('create_cue', {
      ...w,
      question: '終了済み会議の準備方針',
      expires_at: '2020-01-01T00:00:00+09:00',
      facts: [
        {
          fact_type: 'schedule',
          quote_or_fact: '過去の時刻',
          source_id_or_url: 'sched-1',
          source_label: '予定表',
          observed_at: '2020-01-01T00:00:00+09:00',
        },
      ],
      will_change: ['下書き案'],
      will_not_touch: ['送信'],
      allowed_operations: [],
      forbidden_operations: ['send'],
    });
    return { ...w, ...c };
  });

  // Impr 1: UI disables execute button on expired cue, server rejects proceed with CUE_EXPIRED, cancel still works
  assert.equal($('article .primary').disabled, true);
  assert.match($('article').textContent, /期限経過/);
  const rejected = await a.human({
    work_id: (await (await a.human()).json()).items[0].work_id,
    cue_id: (await (await a.human()).json()).items[0].cue_id,
    revision: 1,
    confirmed_state_version: 0,
    action_type: 'proceed',
    execute: true,
    idempotency_key: crypto.randomUUID(),
  });
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).code, 'CUE_EXPIRED');
  $('article button[data-action="cancel"]').click();
  await until(() => $$('nav button')[4]?.textContent.includes('静観・終了 1'));

  // Impr 4: duplicate option IDs and multiple is_recommended are rejected by server guards
  const w2 = (await tool('ensure_work', { title: '検証2', dedup_key: crypto.randomUUID() }))
    .structuredContent;
  const baseCue = {
    ...w2,
    question: '選択肢検証',
    facts: [
      {
        fact_type: 'quote',
        quote_or_fact: '根拠あり',
        source_id_or_url: 'src-1',
        source_label: '資料',
        observed_at: '2026-01-01T00:00:00+09:00',
      },
    ],
    will_change: ['タスク追記'],
    will_not_touch: ['原本'],
    allowed_operations: [],
    forbidden_operations: ['send'],
  };
  const dupRes = await tool('create_cue', {
    ...baseCue,
    options: [
      { id: 'same', label: '案A', action_verb: '反映' },
      { id: 'same', label: '案B', action_verb: '反映' },
    ],
  });
  assert.equal(dupRes.isError, true);
  assert.equal(dupRes.structuredContent.code, 'MISSING_EVIDENCE_OR_SCOPE');

  const multiRec = await tool('create_cue', {
    ...baseCue,
    options: [
      { id: 'a', label: '案A', action_verb: '反映', is_recommended: true },
      { id: 'b', label: '案B', action_verb: '反映', is_recommended: true },
    ],
  });
  assert.equal(multiRec.isError, true);
  assert.equal(multiRec.structuredContent.code, 'MISSING_EVIDENCE_OR_SCOPE');

  // Impr 2: stale pending_pickup after work_wide decision moves out of Working tab
  const cA = (await tool('create_cue', { ...baseCue, question: 'カードA' })).structuredContent;
  await a.human({
    ...w2,
    ...cA,
    action_type: 'proceed',
    execute: true,
    idempotency_key: crypto.randomUUID(),
  });
  const cB = (await tool('create_cue', { ...baseCue, question: 'カードB' })).structuredContent;
  await a.human({
    ...w2,
    ...cB,
    action_type: 'steer',
    execute: true,
    instruction: '新方針で統一',
    scope: 'work_wide',
    idempotency_key: crypto.randomUUID(),
  });
  $('#refresh').click();
  await until(() => $$('nav button')[2]?.textContent.includes('作業中 1'));
  assert.match($$('nav button')[4].textContent, /静観・終了 2/);
  $$('nav button')[4].click();
  await until(() => $('article')?.textContent.includes('案件版が更新されたため失効'));
});

test('MCP initialize, server/discover, and tools/list advertise rich instructions and schema descriptions (Impr 6, 7)', async (t) => {
  const a = await runtime();
  t.after(() => a.close());
  const init = await a.rpc('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '0.0.1' },
  });
  assert.match(init.result.instructions, /chief of staff/i);
  assert.match(init.result.instructions, /1 CUE = 1 TARGET/i);

  const discover = await a.rpc('server/discover', {});
  assert.equal(discover.result.instructions, init.result.instructions);

  const tools = (await a.rpc('tools/list')).result.tools;
  const createCue = tools.find((tool) => tool.name === 'create_cue');
  assert.match(createCue.description, /proposal_summary/);
  assert.match(createCue.description, /target_ref/);
  assert.match(createCue.description, /1 concrete target and 1 primary operation/);
  assert.ok(createCue.inputSchema.properties.proposal_summary?.description);
  assert.ok(createCue.inputSchema.properties.expires_at?.description);
  assert.ok(createCue.inputSchema.properties.options?.description);
});
