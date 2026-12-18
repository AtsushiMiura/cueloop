import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function sandbox(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'cueloop-ci-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (path, contents) => writeFileSync(join(cwd, path), contents);
  const run = (script) =>
    spawnSync(process.execPath, [resolve('scripts', script)], { cwd, encoding: 'utf8' });
  return { cwd, file, run };
}

test('Public guard checks staged blobs, ignored paths and deployment identifiers without logging secrets', (t) => {
  const { cwd, file, run } = sandbox(t);
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q');
  file('.gitignore', '*.private\n');
  file('guide.md', 'cl_pat_  https://cueloop.example.test');
  file('unused.private', 'never staged');
  git('add', '.');
  const ok = run('check-public.mjs');
  assert.equal(ok.status, 0, ok.stderr);
  const paths = [
    'mise.local.toml',
    'wrangler.local.jsonc',
    'playbook.local.md',
    '.dev.vars.test',
    '.env.staging',
    'forced.private',
  ];
  for (const path of paths) file(path, 'local');
  const secrets = [
    'cl_pat_' + 'Z'.repeat(32),
    'ghp_' + 'Z'.repeat(36),
    '-----BEGIN ' + 'PRIVATE KEY-----',
    'HOOK_KEY=' + 'Z'.repeat(36),
    'worker:' + 'f'.repeat(32),
    'oauth_' + 'f'.repeat(64),
    'GCP_PROJECT_ID=' + 'sample-project',
    'projects/' + '9'.repeat(12) + '/locations/global',
    'https://cueloop.' + 'fixture' + '.com',
  ];
  file('guide.md', secrets.join('\n'));
  git('add', '-f', 'guide.md', ...paths);
  file('guide.md', 'clean working tree copy');
  const failure = run('check-public.mjs');
  assert.equal(failure.status, 1);
  for (const path of paths) assert.ok(failure.stderr.includes(path));
  for (const [i, value] of secrets.entries()) {
    assert.ok(failure.stderr.includes('"guide.md" line ' + (i + 1) + ' -'));
    assert.ok(!(failure.stdout + failure.stderr).includes(value));
  }
});

test('Migration guard checks order, empty invalid references and orphaned rows', (t) => {
  const { cwd, file, run } = sandbox(t);
  mkdirSync(join(cwd, 'migrations'));
  const check = () => run('check-migrations.mjs');
  assert.notEqual(check().status, 0);
  file('migrations/0002_more.sql', 'ALTER TABLE parent ADD COLUMN label TEXT;');
  file('migrations/0001_base.sql', 'CREATE TABLE parent(id INTEGER PRIMARY KEY);');
  assert.equal(check().status, 0);
  file('migrations/0003_child.sql', 'CREATE TABLE child(id REFERENCES absent(id));');
  assert.notEqual(check().status, 0);
  file(
    'migrations/0003_child.sql',
    'PRAGMA foreign_keys=OFF; CREATE TABLE child(id REFERENCES parent(id)); INSERT INTO child VALUES (1); PRAGMA foreign_keys=ON;',
  );
  assert.match(check().stderr, /Foreign key violations/);
});
