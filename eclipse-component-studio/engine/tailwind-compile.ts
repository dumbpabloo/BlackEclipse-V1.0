import fs from 'node:fs';
import path from 'node:path';
import { compile } from '@tailwindcss/node';

type Compiler = Awaited<ReturnType<typeof compile>>;

const compilerCache = new Map<string, Promise<Compiler>>();

function compilerFor(siteRoot: string): Promise<Compiler> {
  const cssPath = path.join(siteRoot, 'src', 'app', 'globals.css');
  const cssText = fs.readFileSync(cssPath, 'utf8');
  const key = `${siteRoot}:${cssText.length}:${cssText.slice(0, 80)}:${cssText.slice(-80)}`;
  let pending = compilerCache.get(key);
  if (!pending) {
    pending = compile(cssText, {
      base: path.dirname(cssPath),
      from: cssPath,
      onDependency() {},
      shouldRewriteUrls: false,
    });
    compilerCache.set(key, pending);
    pending.catch(() => compilerCache.delete(key));
  }
  return pending;
}

/**
 * Compile the exact candidate classes through Eclipse's own Tailwind entry CSS
 * (globals.css + shadcn/tailwind.css + tw-animate-css). This is the preview CSS source of truth.
 */
export async function compilePreviewCss(siteRoot: string, classes: string[]): Promise<string> {
  const compiler = await compilerFor(siteRoot);
  return compiler.build([...new Set(classes)]);
}

export function clearCompilerCache(): void {
  compilerCache.clear();
}
