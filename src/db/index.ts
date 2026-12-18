export type Row = Record<string, any>;
export type Actor = {
  owner: string;
  agent: string | null;
  credential?: string;
  identity?: string;
  scopes: string[];
};
export const json = JSON.stringify,
  id = () => crypto.randomUUID();
export const canonical = (v: any): string =>
  Array.isArray(v)
    ? '[' + v.map(canonical).join(',') + ']'
    : v && typeof v === 'object'
      ? '{' +
        Object.keys(v)
          .sort()
          .map((k) => json(k) + ':' + canonical(v[k]))
          .join(',') +
        '}'
      : json(v);
export const bytes = (s: string) => new TextEncoder().encode(s);
export const hash = async (s: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(s))), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('');
export class Problem extends Error {
  details: Row;
  constructor(code: string, details: Row = {}) {
    super(code);
    this.details = details;
  }
}
export function requireThat(ok: unknown, code: string, extra?: Row): asserts ok {
  if (!ok) throw new Problem(code, extra);
}
export function read(db: D1Database) {
  return {
    one: (q: string, ...args: any[]) =>
      db
        .prepare(q)
        .bind(...args)
        .first<Row>(),
    all: async (q: string, ...args: any[]) =>
      (
        await db
          .prepare(q)
          .bind(...args)
          .all<Row>()
      ).results,
  };
}
export type Tx = ReturnType<typeof transaction>;
function transaction(db: D1Database, a: Actor, seq: number) {
  const attempt = id(),
    owner = a.owner,
    now = Date.now();
  const writes = [
    db
      .prepare('UPDATE users SET seq=seq+1,attempt=? WHERE user_id=? AND seq=?')
      .bind(attempt, owner, seq),
  ];
  // Only this winning attempt can mutate rows in the remaining batch.
  function write(sql: string, ...params: any[]) {
    writes.push(
      db
        .prepare(sql + ' AND EXISTS(SELECT 1 FROM users WHERE user_id=? AND attempt=?)')
        .bind(...params, owner, attempt),
    );
  }
  function insert(table: string, row: Row) {
    write(
      'INSERT INTO ' +
        table +
        ' (' +
        Object.keys(row) +
        ') SELECT ' +
        Object.keys(row).map(() => '?') +
        ' WHERE 1',
      ...Object.values(row),
    );
  }
  return { ...read(db), a, owner, now, write, insert, writes };
}
const receipt = `SELECT u.user_id,u.seq,r.request_hash,r.result_ref FROM users u
  LEFT JOIN idempotency_receipts r ON r.owner_user_id=u.user_id
    AND r.actor_id=? AND r.operation=? AND r.idempotency_key=? WHERE u.user_id=?`;
export type Snapshot = { select: string; args: (string | null)[] };
export async function atomic(
  db: D1Database,
  a: Actor,
  op: string,
  input: Row,
  fn: (t: Tx, snapshot: Row) => Promise<Row>,
  after?: (r: Row) => void,
  extra?: Snapshot,
) {
  const key = [a.owner, a.agent ? 'agent:' + a.agent : 'human', op, input.idempotency_key],
    digest = await hash(canonical(input));
  // Load optional operation data at the same sequence as the receipt on every CAS retry.
  const sql = extra ? `WITH snapshot AS (${receipt}) ${extra.select}` : receipt;
  const bindings = [...key.slice(1), a.owner, ...(extra?.args ?? [])];
  const { one } = read(db);
  for (let i = 0; i < 8; i++) {
    const old = await one(sql, ...bindings);
    requireThat(old && Number.isInteger(old.seq), 'FORBIDDEN');
    const seq = old.seq;
    if (old.request_hash != null) {
      requireThat(old.request_hash === digest, 'IDEMPOTENCY_CONFLICT');
      return JSON.parse(old.result_ref);
    }
    const t = transaction(db, a, seq);
    let r: Row;
    try {
      r = await fn(t, old);
    } catch (e) {
      if (
        e instanceof Problem &&
        (await one('SELECT seq FROM users WHERE user_id=?', a.owner))?.seq !== seq
      )
        continue;
      throw e;
    }
    t.write(
      'INSERT INTO idempotency_receipts SELECT ?,?,?,?,?,?,? WHERE 1',
      ...key,
      digest,
      json(r),
      t.now,
    );
    const [win] = await db.batch(t.writes);
    if (win.meta.changes) {
      after?.(r);
      return r;
    }
  }
  throw new Problem('RETRY_CONFLICT');
}
