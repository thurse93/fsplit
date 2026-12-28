import fs from 'node:fs';
import path from 'node:path';

export default async function globalTeardown(): Promise<void> {
  const sqlitePath = process.env.FSPLIT_E2E_SQLITE_PATH;
  if (!sqlitePath) {
    return;
  }

  const dbDir = path.dirname(sqlitePath);
  if (path.basename(dbDir).startsWith('fsplit-e2e-')) {
    try {
      fs.rmSync(dbDir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup if the Go server is still releasing SQLite WAL handles.
    }
  }
}
