import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

// Guard: never import the @phosphor-icons/react package ROOT from app code.
//
// The root is a barrel over ~1,500 icon modules. Importing it makes Vite (and
// every vitest worker) transform and execute all of them — measured at ~26s per
// test file, which took the whole suite from ~70s to ~390s. All icons must come
// from `@/lib/icons`, which imports each icon from its deep
// `@phosphor-icons/react/dist/csr/<Name>` entry.
//
// Type-only imports are fine: they erase at transform time.

const SRC = path.resolve(__dirname, '..', '..');
const ALLOWED = path.join(SRC, 'lib', 'icons', 'index.ts');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      walk(p, out);
    } else if (/\.(ts|tsx|mts)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(p);
    }
  }
  return out;
}

const ROOT_IMPORT = /(?:^|\n)\s*import\s+(?!type\b)[^;]*?\bfrom\s*['"]@phosphor-icons\/react['"]/;

describe('icon imports go through the deep-entry surface', () => {
  it('no app module imports the @phosphor-icons/react root barrel', () => {
    const offenders = walk(SRC).filter((file) => {
      if (file === ALLOWED) return false;
      return ROOT_IMPORT.test(fs.readFileSync(file, 'utf8'));
    });
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it('the icon surface imports each icon from a deep dist/csr entry', () => {
    const source = fs.readFileSync(ALLOWED, 'utf8');
    expect(source).not.toMatch(ROOT_IMPORT);
    expect(source).toMatch(/@phosphor-icons\/react\/dist\/csr\/[A-Za-z]+/);
  });
});
