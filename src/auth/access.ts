import { createRemoteJWKSet, jwtVerify } from 'jose';
import { read } from '../db/index.ts';
import type { Env } from '../index.ts';

let cached: { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

export async function identity(req: Request, e: Env, aud?: string) {
  const token = req.headers.get('Cf-Access-Jwt-Assertion'),
    issuer = e.ACCESS_ISSUER;
  if (!token || !aud || !issuer || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer))
    return null;
  if (cached?.issuer !== issuer)
    cached = { issuer, keys: createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer)) };
  const verified = await jwtVerify(token, cached.keys, {
    algorithms: ['RS256'],
    issuer,
    audience: aud,
    requiredClaims: ['exp', 'sub', 'iat'],
  }).catch(() => null);
  if (!verified?.payload.sub || verified.payload.type !== 'app') return null;
  return read(e.DB).one(
    "SELECT identity_id,user_id,email FROM auth_identities WHERE issuer=? AND subject=? AND status='active'",
    issuer,
    verified.payload.sub,
  );
}
