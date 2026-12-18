import { DatabaseSync } from 'node:sqlite';
import { migrations } from './migrations.mjs';

const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
try {
  const files = migrations();
  for (const { name, sql } of files) {
    console.log('Applying', name);
    db.exec(sql);
    if (db.prepare('PRAGMA foreign_keys').get().foreign_keys !== 1)
      throw new Error('Migration left foreign keys disabled');
  }
  // A missing parent or mismatched key can pass foreign_key_check on empty tables.
  // Compile inserts without running them so SQLite resolves the foreign keys.
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all();
  for (const { name } of tables) {
    db.prepare('EXPLAIN INSERT INTO "' + name.replaceAll('"', '""') + '" DEFAULT VALUES');
  }
  const errors = db.prepare('PRAGMA foreign_key_check').all();
  if (errors.length) throw new Error('Foreign key violations: ' + errors.length);
  console.log('OK:', files.length, 'migrations,', tables.length, 'tables, no FK violations');
} finally {
  db.close();
}
