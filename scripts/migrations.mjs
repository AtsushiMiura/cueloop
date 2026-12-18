import { readdirSync, readFileSync } from 'node:fs';

export function migrations() {
  const names = readdirSync('migrations')
    .filter((name) => name.endsWith('.sql'))
    .sort();
  if (!names.length) throw new Error('No SQL migrations found');
  return names.map((name) => ({ name, sql: readFileSync('migrations/' + name, 'utf8') }));
}
