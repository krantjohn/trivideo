// Runs once AFTER all node --test child processes have exited (no concurrent deletion races).
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempRoot = os.tmpdir();
const protectedNames = new Set(['trivideo-blackdiag', 'trivideo-installed']);
let removed = 0;
try {
  for (const name of fs.readdirSync(tempRoot)) {
    if (!name.startsWith('trivideo-')) continue;
    if (protectedNames.has(name)) continue;
    const full = path.join(tempRoot, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isDirectory()) continue;
      fs.rmSync(full, { recursive: true, force: true });
      removed++;
    } catch {}
  }
} catch {}
if (process.env.VERBOSE_CLEANUP === '1') console.log(`[test-cleanup] removed ${removed} temp dirs`);
