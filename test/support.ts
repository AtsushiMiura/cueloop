import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { randomBytes } from 'node:crypto';
import { hash } from '../src/db/index.ts';
import { schemas } from '../src/core/guards.ts';
import { migrations } from '../scripts/migrations.mjs';
const config = JSON.parse(readFileSync('wrangler.example.jsonc', 'utf8'));
const sql = migrations()
  .map((f) => f.sql)
  .join('\n');
export function sqlite() {
  const native = new DatabaseSync(':memory:');
  native.exec(sql);
  return {
    prepare(query) {
      const s = native.prepare(query);
      return {
        bind(...args) {
          return {
            first: async () => s.get(...args) ?? null,
            all: async () => ({ results: s.all(...args) }),
            run: () => ({ meta: s.run(...args) }),
          };
        },
      };
    },
    async batch(queries) {
      native.exec('BEGIN IMMEDIATE');
      try {
        const rows = queries.map((q) => q.run());
        native.exec('COMMIT');
        return rows;
      } catch (e) {
        native.exec('ROLLBACK');
        throw e;
      }
    },
    close() {
      native.close();
    },
  };
}
export const scopes = [...Object.keys(schemas), 'events'];
export const token = () => randomBytes(32).toString('base64url');
export async function seed(db) {
  const pats = {};
  for (const u of ['owner', 'other'])
    await db.prepare('INSERT INTO users(user_id,display_name) VALUES(?,?)').bind(u, u).run();
  for (const a of ['alpha', 'beta', 'foreign']) {
    const u = a === 'foreign' ? 'other' : 'owner',
      pat = 'cl_pat_' + token();
    pats[a] = pat;
    await db
      .prepare('INSERT INTO agent_clients(agent_id,owner_user_id,scopes) VALUES(?,?,?)')
      .bind(a, u, JSON.stringify(scopes))
      .run();
    await db
      .prepare(
        'INSERT INTO agent_tokens(token_id,owner_user_id,agent_id,token_hash,token_prefix) VALUES(?,?,?,?,?)',
      )
      .bind(a, u, a, await hash(pat), pat.slice(0, 12))
      .run();
  }
  return pats;
}
export async function runtime(extra = {}, entry = 'src/index.ts') {
  const code = await build({
    entryPoints: [entry],
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    conditions: ['workerd', 'worker', 'browser'],
    external: ['node:*', 'cloudflare:*'],
  });
  const pin = token();
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      workers: [
        {
          name: 'local',
          modules: [{ type: 'ESModule', path: 'index.js', contents: code.outputFiles[0].text }],
          compatibilityDate: config.compatibility_date,
          compatibilityFlags: config.compatibility_flags,
          d1Databases: ['DB'],
          bindings: {
            LOCAL_PIN_ENABLED: 'true',
            LOCAL_USER: 'owner',
            LOCAL_PIN: pin,
            HOOK_KEY: randomBytes(32).toString('base64'),
            HOOK_HOST: 'receiver.example.org',
          },
          outboundService: () => new Response(null, { status: 403 }),
          ...extra,
        },
      ],
    }),
  );
  try {
    const db = await mf.getD1Database('DB');
    await db.batch(
      sql
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => db.prepare(s)),
    );
    const pats = await seed(db);
    const origin = (await mf.ready).origin;
    const rpc = async (method, params = {}, agent = 'alpha') => {
      const r = await mf.dispatchFetch(origin + '/mcp', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + pats[agent],
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const raw = await r.text();
      return JSON.parse(raw.match(/^data: (.+)$/m)?.[1] ?? raw);
    };
    const human = (body, headers = {}) =>
      mf.dispatchFetch(origin + '/api/human/' + (body ? 'submit_decision' : 'inbox'), {
        method: body ? 'POST' : 'GET',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Human-Pin': pin, ...headers },
        body: JSON.stringify(body),
      });
    return { mf, db, pats, pin, rpc, human, close: () => mf.dispose() };
  } catch (e) {
    await mf.dispose();
    throw e;
  }
}
