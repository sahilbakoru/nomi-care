// Syntax check for the whole project — no dependencies, no TypeScript.
//
//   npm run check        # or: npm run typecheck
//
// Runs `node --check` (the real V8 parser) over every .js/.mjs/.cjs file in the
// repo and exits non-zero if any file fails. This is what replaces VS Code's
// TypeScript language-service validation, which is disabled for this plain-JS
// project in .vscode/settings.json so the Problems panel stays clean.

import { readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', '.git', '.vscode', 'dist', 'build', 'coverage']);
const EXTS = new Set(['.js', '.mjs', '.cjs']);

function collect(dir, out = []) {
  for (const entry of readdirSync(dir).sort()) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collect(full, out);
    else if (EXTS.has(extname(entry))) out.push(full);
  }
  return out;
}

const files = collect(ROOT);
const failures = [];

for (const file of files) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    const detail = String(err.stderr || err.message)
      .split('\n')
      .filter((line) => line.trim())
      .slice(0, 6)
      .join('\n    ');
    failures.push({ file: relative(ROOT, file), detail });
  }
}

if (failures.length) {
  console.error(`\n✗ ${failures.length} of ${files.length} file(s) failed to parse:\n`);
  for (const { file, detail } of failures) console.error(`  ${file}\n    ${detail}\n`);
  process.exit(1);
}

console.log(`✓ ${files.length} file(s) parsed cleanly (node --check)`);
