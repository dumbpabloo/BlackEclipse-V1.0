import { describe, expect, it } from 'vitest';
import { applyEditsToClasses, generateUtility, type ClassConfig } from '../engine/class-engine';
import { buildBoxShadow, computedStyleToCss, cssToEdits, editsToInlineStyle, parseBoxShadow } from '../src/styles-css';
import type { ComputedStyle } from '../src/types';

const config: ClassConfig = { spacingPx: 4.32, radiusPx: 9.6 };

describe('class engine — extended design utilities', () => {
  it('generates shadows, gradients, blur, positioning and typography effects', () => {
    expect(generateUtility('textShadow', 'md', config).base).toBe('text-shadow-md');
    expect(generateUtility('textShadow', '0 1px 2px rgba(0,0,0,.4)', config).base).toBe('text-shadow-[0_1px_2px_rgba(0,0,0,.4)]');
    expect(generateUtility('boxShadow', '0 8px 24px rgba(0, 0, 0, 0.35)', config).base).toBe('shadow-[0_8px_24px_rgba(0,_0,_0,_0.35)]');
    expect(generateUtility('backgroundImage', 'linear-gradient(135deg, #a3ff4a, transparent)', config).base).toBe('bg-[image:linear-gradient(135deg,_#a3ff4a,_transparent)]');
    expect(generateUtility('backgroundImage', 'none', config).base).toBe('bg-none');
    expect(generateUtility('blur', '4px', config).base).toBe('blur-[4px]');
    expect(generateUtility('blur', 'lg', config).base).toBe('blur-lg');
    expect(generateUtility('backdropBlur', 'lg', config).base).toBe('backdrop-blur-lg');
    expect(generateUtility('position', 'absolute', config).base).toBe('absolute');
    expect(generateUtility('top', '21.6px', config).base).toBe('top-5');
    expect(generateUtility('right', 'auto', config).base).toBe('right-auto');
    expect(generateUtility('left', '-10px', config).base).toBe('-left-[10px]');
    expect(generateUtility('zIndex', '10', config).base).toBe('z-10');
    expect(generateUtility('zIndex', '25', config).base).toBe('z-[25]');
    expect(generateUtility('zIndex', 'auto', config).base).toBe('z-auto');
    expect(generateUtility('fontStyle', 'italic', config).base).toBe('italic');
    expect(generateUtility('textDecoration', 'underline', config).base).toBe('underline');
    expect(generateUtility('objectFit', 'cover', config).base).toBe('object-cover');
  });

  it('removes only conflicting utilities for the new properties', () => {
    const image = applyEditsToClasses(
      ['shadow-md', 'bg-gradient-to-r', 'bg-red-500', 'text-shadow-sm'],
      [{ property: 'backgroundImage', value: 'linear-gradient(180deg, #000, #fff)' }],
      config,
    );
    expect(image.classes).toContain('bg-[image:linear-gradient(180deg,_#000,_#fff)]');
    expect(image.classes).not.toContain('bg-gradient-to-r');
    expect(image.classes).toContain('bg-red-500');
    expect(image.classes).toContain('shadow-md');
    expect(image.classes).toContain('text-shadow-sm');

    const text = applyEditsToClasses(['text-shadow-md', 'text-sm'], [{ property: 'textColor', value: '#ffffff' }], config);
    expect(text.classes).toContain('text-shadow-md');
    expect(text.classes).toContain('text-sm');
    expect(text.classes).toContain('text-[#ffffff]');

    const blur = applyEditsToClasses(['blur-sm', 'backdrop-blur-sm'], [{ property: 'blur', value: '8px' }], config);
    expect(blur.classes).toContain('blur-[8px]');
    expect(blur.classes).not.toContain('blur-sm');
    expect(blur.classes).toContain('backdrop-blur-sm');
  });

  it('rejects malformed values with readable messages', () => {
    expect(() => generateUtility('backgroundImage', 'red', config)).toThrow(/gradient/i);
    expect(() => generateUtility('zIndex', 'ten', config)).toThrow(/integer/i);
    expect(() => generateUtility('boxShadow', '0 8px; color:red', config)).toThrow(/CSS shadow/i);
  });
});

function computed(overrides: Partial<ComputedStyle> = {}): ComputedStyle {
  return {
    rect: { x: 0, y: 0, width: 120, height: 40 },
    width: 120,
    height: 40,
    paddingTop: 12,
    paddingRight: 16,
    paddingBottom: 12,
    paddingLeft: 16,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    gap: 0,
    rowGap: 0,
    fontSize: 14,
    fontWeight: 600,
    color: 'rgb(233, 236, 241)',
    backgroundColor: 'rgb(15, 17, 20)',
    borderTopWidth: 1,
    borderColor: 'rgb(36, 41, 49)',
    borderStyle: 'solid',
    borderRadius: 9.6,
    borderRadiusTop: 9.6,
    borderRadiusRight: 9.6,
    borderRadiusBottom: 9.6,
    borderRadiusLeft: 9.6,
    boxShadow: 'rgba(0, 0, 0, 0.35) 0px 8px 24px 2px',
    textShadow: 'none',
    backgroundImage: 'none',
    filter: 'blur(2px)',
    backdropFilter: 'none',
    opacity: 85,
    position: 'static',
    top: 'auto',
    right: 'auto',
    bottom: 'auto',
    left: 'auto',
    zIndex: 'auto',
    fontStyle: 'normal',
    textDecoration: 'none',
    objectFit: 'fill',
    display: 'flex',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'nowrap',
    gridTemplateColumns: 'none',
    textAlign: 'left',
    textTransform: 'none',
    whiteSpace: 'normal',
    overflowX: 'visible',
    lineHeight: 20,
    letterSpacing: 0,
    fontFamily: 'Segoe UI, sans-serif',
    maxWidth: 'none',
    maxHeight: 'none',
    ...overrides,
  };
}

describe('styles-css copy/paste helpers', () => {
  it('parses and rebuilds a box-shadow with inset, spread, color and alpha', () => {
    const parsed = parseBoxShadow('rgba(0, 0, 0, 0.35) 0px 8px 24px 2px');
    expect(parsed).toMatchObject({ inset: false, x: 0, y: 8, blur: 24, spread: 2, color: '#000000', alpha: 35 });
    const built = buildBoxShadow({ ...parsed!, inset: true, color: '#a3ff4a', alpha: 50 });
    expect(built).toBe('inset 0px 8px 24px 2px rgba(163, 255, 74, 0.5)');
    expect(parseBoxShadow(built)).toMatchObject({ inset: true, x: 0, y: 8, blur: 24, spread: 2, color: '#a3ff4a', alpha: 50 });
    expect(parseBoxShadow('lg')).toBeNull();
  });

  it('turns pasted CSS declarations into semantic edits and reports skipped properties', () => {
    const parsed = cssToEdits(
      `padding: 12px 16px;
       border-radius: 12px;
       box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
       background-image: linear-gradient(135deg, rgba(163, 255, 74, 0.16), transparent 62%);
       color: rgb(233, 236, 241);
       opacity: 0.5;
       position: absolute;
       top: 12px;
       z-index: 25;
       display: flex;
       flex-direction: column;
       justify-content: space-between;
       cursor: pointer;`,
      'hover',
    );
    const byProp = Object.fromEntries(parsed.edits.map((edit) => [edit.property, edit.value]));
    expect(byProp.paddingTop).toBe('12px');
    expect(byProp.paddingRight).toBe('16px');
    expect(byProp.paddingBottom).toBe('12px');
    expect(byProp.paddingLeft).toBe('16px');
    expect(byProp.borderRadius).toBe('12px');
    expect(byProp.boxShadow).toBe('0 8px 24px rgba(0, 0, 0, 0.35)');
    expect(byProp.backgroundImage).toContain('linear-gradient(135deg');
    expect(byProp.textColor).toBe('rgb(233, 236, 241)');
    expect(byProp.opacity).toBe('50');
    expect(byProp.position).toBe('absolute');
    expect(byProp.top).toBe('12px');
    expect(byProp.zIndex).toBe('25');
    expect(byProp.display).toBe('flex');
    expect(byProp.flexDirection).toBe('col');
    expect(byProp.justifyContent).toBe('between');
    expect(parsed.skipped.map((s) => s.property)).toEqual(['cursor']);
    expect(parsed.edits.every((edit) => edit.variant === 'hover')).toBe(true);
  });

  it('copies computed CSS that round-trips back into semantic edits', () => {
    const css = computedStyleToCss(
      computed({
        position: 'absolute',
        top: '12px',
        backgroundImage: 'linear-gradient(180deg, rgba(163, 255, 74, 0.16), transparent)',
        textShadow: 'rgba(0, 0, 0, 0.5) 0px 1px 2px 0px',
        zIndex: '10',
      }),
    );
    expect(css).toContain('padding: 12px 16px 12px 16px;');
    expect(css).toContain('box-shadow: rgba(0, 0, 0, 0.35) 0px 8px 24px 2px;');
    expect(css).toContain('background-image: linear-gradient(180deg, rgba(163, 255, 74, 0.16), transparent);');
    expect(css).toContain('position: absolute;');
    expect(css).toContain('top: 12px;');
    expect(css).toContain('filter: blur(2px);');
    expect(css).toContain('opacity: 0.85;');
    const parsed = cssToEdits(css);
    const byProp = Object.fromEntries(parsed.edits.map((edit) => [edit.property, edit.value]));
    expect(byProp.boxShadow).toBe('rgba(0, 0, 0, 0.35) 0px 8px 24px 2px');
    expect(byProp.backgroundImage).toBe('linear-gradient(180deg, rgba(163, 255, 74, 0.16), transparent)');
    expect(byProp.textShadow).toBe('rgba(0, 0, 0, 0.5) 0px 1px 2px 0px');
    expect(byProp.blur).toBe('2px');
    expect(byProp.fontWeight).toBe('600');
    expect(byProp.fontFamily).toBe('sans');
    expect(byProp.display).toBe('flex');
    expect(byProp.justifyContent).toBe('between');
    expect(byProp.position).toBe('absolute');
    expect(byProp.zIndex).toBe('10');
    expect(byProp.opacity).toBe('85');
    expect(parsed.skipped).toHaveLength(0);
  });

  it('maps base edits to inline !important overrides and skips variant edits', () => {
    const style = editsToInlineStyle([
      { property: 'paddingTop', value: '20' },
      { property: 'paddingX', value: '12px' },
      { property: 'backgroundColor', value: '#0000ff' },
      { property: 'textColor', value: 'token:primary' },
      { property: 'boxShadow', value: '0 8px 24px rgba(0, 0, 0, 0.35)' },
      { property: 'borderRadius', value: 'full' },
      { property: 'backgroundImage', value: 'linear-gradient(90deg, #f00, #00f)' },
      { property: 'opacity', value: '50' },
      { property: 'top', value: '-10px' },
      { property: 'fontSize', value: '17' },
      { property: 'borderStyle', value: 'dashed' },
      { property: 'textColor', value: '#ff0000', variant: 'hover' },
      { property: 'width', value: '' },
    ]);
    expect(style).toMatchObject({
      'padding-top': '20px',
      'padding-left': '12px',
      'padding-right': '12px',
      'background-color': '#0000ff',
      color: 'var(--primary)',
      'box-shadow': '0 8px 24px rgba(0, 0, 0, 0.35)',
      'border-radius': '9999px',
      'background-image': 'linear-gradient(90deg, #f00, #00f)',
      opacity: '0.5',
      top: '-10px',
      'font-size': '17px',
      'border-style': 'dashed',
    });
    expect(style).not.toHaveProperty('width');
    expect(style).not.toHaveProperty('color-mix');
    expect(editsToInlineStyle([{ property: 'boxShadow', value: 'lg' }])['box-shadow']).toBe('var(--shadow-lg)');
    expect(editsToInlineStyle([{ property: 'backgroundColor', value: 'token:primary/50' }])['background-color']).toBe('color-mix(in oklab, var(--primary) 50%, transparent)');
  });

  it('ignores unsupported filter values and reverts to clearable keywords', () => {
    const parsed = cssToEdits('filter: drop-shadow(0 2px 4px red); text-decoration: none; display: none; font-style: normal;');
    expect(parsed.skipped.map((s) => s.property)).toEqual(['filter']);
    expect(parsed.edits.find((e) => e.property === 'textDecoration')?.value).toBe('no-underline');
    expect(parsed.edits.find((e) => e.property === 'display')?.value).toBe('hidden');
    expect(parsed.edits.find((e) => e.property === 'fontStyle')?.value).toBe('not-italic');
  });
});
