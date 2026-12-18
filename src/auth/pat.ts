import { hash, read, type Actor } from '../db/index.ts';
export async function authenticate(db: D1Database, header: string | null): Promise<Actor | null> {
  const token = header?.match(/^Bearer (cl_pat_[A-Za-z0-9_-]{32,128})$/i)?.[1];
  if (!token?.startsWith('cl_pat_')) return null;
  const c = await read(db).one(
    "SELECT c.*,t.token_id FROM agent_tokens t JOIN agent_clients c USING(owner_user_id,agent_id) WHERE c.auth_type='pat' AND t.token_hash=? AND t.status='active' AND c.status='active' AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>?)",
    await hash(token),
    Date.now(),
  );
  return c
    ? { owner: c.owner_user_id, agent: c.agent_id, credential: c.token_id, scopes: JSON.parse(c.scopes) }
    : null;
}
