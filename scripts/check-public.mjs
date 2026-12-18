import { execFileSync } from 'node:child_process';

// Inspect the Git index, including forced additions. Never follow a working-tree symlink.
const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const entries = (...args) =>
  git('ls-files', '-z', ...args)
    .split('\0')
    .filter(Boolean);
try {
  if (git('rev-parse', '--show-prefix').trim()) throw new Error('Not at checkout root');
} catch {
  console.error('Run the guard from the root of a Git checkout with files staged.');
  process.exit(1);
}
const ignored = new Set(entries('--cached', '--ignored', '--exclude-per-directory=.gitignore'));
const local =
  /(?:^|\/)(?:mise\.local\.toml|wrangler(?:\.[^/]+)?\.(?:toml|jsonc?)|[^/]*\.local\.md|\.env[^/]*|\.dev\.vars[^/]*|\.wrangler\/.*|[^/]*\.(?:pem|p12|pfx|key)|[^/]*(?:service-account|vertex-sa)[^/]*\.json)$/i;
const rules = [
  ['CueLoop PAT', /cl_pat_[a-z0-9_-]{8,}/i],
  ['private key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
  [
    'access token',
    /(?:gh[pousr]_|github_pat_|npm_|glpat-|xox[baprs]-|sk-(?:proj-)?|whsec_|ya29\.|cfut_|cfat_)[a-z0-9_+/=-]{16,}/i,
  ],
  ['cloud credential', /(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|GOCSPX-[A-Za-z0-9_-]{16,}/],
  ['bearer or JWT', /\bBearer\s+[a-z0-9][a-z0-9._~+:/=-]{14,}|eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/i],
  [
    'literal secret',
    /\b(?:[a-z0-9_-]*[_-])?(?:api[_-]?key|secret|secret[_-]?key|access[_-]?key|token|password|hook_key|private_key|client_secret|[a-z]+_token)["']?\s*[:=]\s*(?:["'][a-z0-9_+./=-]{16,}|[a-z0-9_+/=-]{16,})/i,
  ],
  [
    'project ID',
    /\b(?:(?:gcp|google_cloud)[_-]?)?project(?:[_-]?id)?["']?\s*[:=]\s*["']?(?!fixture["'\s,])[a-z][a-z0-9-]{4,28}[a-z0-9](?=["'\s,]|$)/i,
  ],
  ['project number', /(?:^|[^0-9])\d{10,12}(?!\d)|projects\/\d+\/locations/],
  [
    'deployment identifier',
    /(?:^|[^a-z0-9])(?:[a-f0-9]{32}|[a-f0-9]{64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})(?![a-z0-9])/i,
  ],
  ['personal path', /\/(?:Users|home)\/[a-zA-Z0-9_.-]+\//],
];

// Exact public service hosts and reserved example domains only. Do not list tenant names here.
const publicHosts = new Set([
  'aiplatform.googleapis.com',
  'chatgpt.com',
  'developers.cloudflare.com',
  'github.com',
  'opencollective.com',
  'patreon.com',
  'paypal.me',
  'registry.npmjs.org',
  'workers.dev',
  'fixture.cloudflareaccess.com',
  'team.cloudflareaccess.com',
]);
const host =
  /\b(?:[a-z0-9-]+\.)+(?:com|net|org|jp|app|dev|io|cloud|co|info|ai|xyz|me|site|tech)\b|(?<=https?:\/\/|@)(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi;
function violation(text) {
  for (const [label, pattern] of rules) if (pattern.test(text)) return label;
  for (const [name] of text.matchAll(host)) {
    // These two code expressions resemble DNS names.
    if (name === 'e.AI' || name === 'env.dev') continue;
    if (publicHosts.has(name.toLowerCase())) continue;
    if (/(?:^|\.)(?:example\.(?:org|net|com)|test|invalid|example|localhost)$/i.test(name)) continue;
    return 'unrecognized domain';
  }
}

let failures = 0;
function reject(file, rule, line = 0) {
  // Match content, secret values and suspicious filenames must not appear in Actions logs.
  const path = violation(file) ? '[redacted path]' : JSON.stringify(file);
  console.error('Blocked', path, 'line', line, '-', rule);
  failures++;
}

const files = entries('--stage');
if (!files.length) throw new Error('No tracked files to inspect');
for (const entry of files) {
  const [mode, oid, stage] = entry.slice(0, entry.indexOf('\t')).split(' ');
  const path = entry.slice(entry.indexOf('\t') + 1);
  if (ignored.has(path) || (local.test(path) && path !== 'wrangler.example.jsonc')) {
    reject(path, 'local or ignored file');
    continue;
  }
  if (stage !== '0' || mode === '160000') {
    reject(path, 'unresolved entry or submodule');
    continue;
  }
  if (violation(path)) reject(path, 'sensitive filename');
  const lines = git('cat-file', 'blob', oid).split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    const rule = violation(line);
    if (rule) reject(path, rule, i + 1);
  }
}
if (failures) process.exitCode = 1;
else console.log('Checked', files.length, 'tracked files');
