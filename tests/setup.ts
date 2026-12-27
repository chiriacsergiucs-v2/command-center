import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Each test file gets its own data directory (master key, backups).
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-test-'));
