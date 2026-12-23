import React from 'react';
import { describe, expect, it } from 'vitest';
import { normalizeDynamicModule } from './next-dynamic';

// `React.lazy` reads `.default` from the loader's result. A memo/forwardRef
// component is an object, so treating it as a module namespace leaves
// `default` undefined and React throws minified error #306 (@monaco-editor's
// Editor is exactly this shape).
describe('normalizeDynamicModule', () => {
  it('wraps a plain function component', () => {
    const View = () => null;
    expect(normalizeDynamicModule(View)).toEqual({ default: View });
  });

  it('wraps a React.memo component object instead of passing it through', () => {
    const MemoView = React.memo(function MemoView() {
      return null;
    });
    const normalized = normalizeDynamicModule(MemoView);
    expect(normalized).toEqual({ default: MemoView });
    expect(normalized.default).toBe(MemoView);
  });

  it('preserves a module namespace that already has a default export', () => {
    const View = React.memo(function MemoView() {
      return null;
    });
    const namespace = { default: View, View };
    expect(normalizeDynamicModule(namespace)).toBe(namespace);
  });
});
