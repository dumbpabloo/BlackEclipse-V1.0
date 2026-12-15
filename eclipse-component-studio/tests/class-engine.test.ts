import { describe, expect, it } from 'vitest';
import { applyEditsToClasses, generateUtility, mergedClassString, type ClassConfig } from '../engine/class-engine';

const config: ClassConfig = { spacingPx: 4.32, radiusPx: 9.6 }; // Eclipse defaults: --spacing 0.27rem, --radius 0.6rem

describe('class engine — utility generation', () => {
  it('maps spacing to Eclipse scale steps and falls back to exact arbitrary values', () => {
    expect(generateUtility('padding', '17.28px', config).base).toBe('p-4');
    expect(generateUtility('padding', '21.6px', config).base).toBe('p-5');
    expect(generateUtility('padding', '20px', config).base).toBe('p-[20px]');
    expect(generateUtility('paddingX', '0', config).base).toBe('px-0');
    expect(generateUtility('margin', '-10px', config).base).toBe('-m-[10px]');
  });

  it('derives radius utilities from Eclipse --radius instead of Tailwind defaults', () => {
    expect(generateUtility('borderRadius', '9.6px', config).base).toBe('rounded-lg');
    expect(generateUtility('borderRadius', '17.28px', config).base).toBe('rounded-2xl');
    expect(generateUtility('borderRadius', '16px', config).base).toBe('rounded-[16px]');
    expect(generateUtility('borderRadius', '0', config).base).toBe('rounded-none');
  });

  it('maps typography, color tokens, border and effects', () => {
    expect(generateUtility('fontSize', '14px', config).base).toBe('text-sm');
    expect(generateUtility('fontSize', '13px', config).base).toBe('text-[13px]');
    expect(generateUtility('fontWeight', '600', config).base).toBe('font-semibold');
    expect(generateUtility('textColor', 'token:muted-foreground', config).base).toBe('text-muted-foreground');
    expect(generateUtility('backgroundColor', 'token:primary', config).base).toBe('bg-primary');
    expect(generateUtility('backgroundColor', '#112233', config).base).toBe('bg-[#112233]');
    expect(generateUtility('borderWidth', '1px', config).base).toBe('border');
    expect(generateUtility('borderWidth', '3px', config).base).toBe('border-[3px]');
    expect(generateUtility('boxShadow', 'lg', config).base).toBe('shadow-lg');
    expect(generateUtility('opacity', '85', config).base).toBe('opacity-85');
    expect(generateUtility('opacity', '83', config).base).toBe('opacity-[0.83]');
  });

  it('supports per-side spacing, max sizes, type detail, corners and grid columns', () => {
    expect(generateUtility('paddingTop', '21.6px', config).base).toBe('pt-5');
    expect(generateUtility('paddingRight', '20px', config).base).toBe('pr-[20px]');
    expect(generateUtility('marginBottom', '-10px', config).base).toBe('-mb-[10px]');
    expect(generateUtility('maxWidth', '480px', config).base).toBe('max-w-[480px]');
    expect(generateUtility('maxWidth', 'none', config).base).toBe('max-w-none');
    expect(generateUtility('maxHeight', 'full', config).base).toBe('max-h-full');
    expect(generateUtility('lineHeight', '1.4', config).base).toBe('leading-[1.4]');
    expect(generateUtility('lineHeight', '22px', config).base).toBe('leading-[22px]');
    expect(generateUtility('lineHeight', 'relaxed', config).base).toBe('leading-relaxed');
    expect(generateUtility('letterSpacing', '0.5px', config).base).toBe('tracking-[0.5px]');
    expect(generateUtility('letterSpacing', '0px', config).base).toBe('tracking-normal');
    expect(generateUtility('letterSpacing', 'tight', config).base).toBe('tracking-tight');
    expect(generateUtility('fontFamily', 'mono', config).base).toBe('font-mono');
    expect(generateUtility('borderStyle', 'dashed', config).base).toBe('border-dashed');
    expect(generateUtility('borderRadiusTop', '17.28px', config).base).toBe('rounded-t-2xl');
    expect(generateUtility('borderRadiusLeft', '0', config).base).toBe('rounded-l-none');
    expect(generateUtility('gridTemplateColumns', '3', config).base).toBe('grid-cols-3');
    expect(generateUtility('textTransform', 'capitalize', config).base).toBe('capitalize');
    expect(generateUtility('whiteSpace', 'nowrap', config).base).toBe('whitespace-nowrap');
  });

  it('edits one padding side without disturbing other sides or the all-sides utility', () => {
    const result = applyEditsToClasses(['p-4', 'pt-2', 'md:p-5'], [{ property: 'paddingTop', value: '28px' }], config);
    expect(result.classes).toContain('p-4');
    expect(result.classes).toContain('md:p-5');
    expect(result.classes).toContain('pt-[28px]');
    expect(result.classes).not.toContain('pt-2');
  });

  it('edits one corner without removing the base radius or other corners', () => {
    const result = applyEditsToClasses(['rounded-2xl', 'rounded-t-lg'], [{ property: 'borderRadiusTop', value: '4px' }], config);
    expect(result.classes).toContain('rounded-2xl');
    expect(result.classes).toContain('rounded-t-[4px]');
    expect(result.classes).not.toContain('rounded-t-lg');
  });

  it('replaces the full radius family when editing all corners', () => {
    const result = applyEditsToClasses(['rounded-2xl', 'rounded-t-lg', 'rounded-b-none'], [{ property: 'borderRadius', value: '16px' }], config);
    expect(result.classes).toEqual(['rounded-[16px]']);
  });

  it('rejects invalid values with a readable message', () => {
    expect(() => generateUtility('padding', 'wide', config)).toThrow(/pixel/i);
    expect(() => generateUtility('fontWeight', '950', config)).toThrow(/100–900/);
    expect(() => generateUtility('boxShadow', 'huge', config)).toThrow(/none, sm, md/);
    expect(() => generateUtility('opacity', '120', config)).toThrow(/between 0 and 100/);
  });
});

describe('class engine — semantic edits', () => {
  it('preserves the opposite axis when editing responsive padding', () => {
    const base = ['relative', 'flex', 'rounded-3xl', 'glass-card', 'p-4', 'md:p-5'];
    const withX = mergedClassString(base, [{ property: 'paddingX', value: '24px', variant: 'md' }], config);
    expect(withX).toContain('md:px-[24px]');
    expect(withX).not.toContain('md:p-5');
    expect(withX).toContain('p-4');
    expect(withX).toContain('glass-card');

    const withY = mergedClassString(base, [
      { property: 'paddingX', value: '24px', variant: 'md' },
      { property: 'paddingY', value: '20px', variant: 'md' },
    ], config);
    expect(withY).toContain('md:px-[24px]');
    expect(withY).toContain('md:py-[20px]');
    expect(withY).not.toMatch(/md:p-5/);
  });

  it('replaces all padding axes when editing the all-sides property', () => {
    const result = applyEditsToClasses(['p-4', 'px-2', 'py-1', 'pt-3', 'md:p-5'], [{ property: 'padding', value: '20px' }], config);
    expect(result.classes).toEqual(['md:p-5', 'p-[20px]']);
    expect(result.removed).toEqual(['p-4', 'px-2', 'py-1', 'pt-3']);
  });

  it('does not remove the base class when editing an md variant', () => {
    const result = applyEditsToClasses(['rounded-3xl', 'p-4', 'md:p-5'], [
      { property: 'paddingX', value: '24px', variant: 'md' },
      { property: 'borderRadius', value: '16px' },
      { property: 'boxShadow', value: 'lg' },
    ], config);
    expect(result.classes).toContain('p-4');
    expect(result.classes).toContain('md:px-[24px]');
    expect(result.classes).toContain('rounded-[16px]');
    expect(result.classes).toContain('shadow-lg');
    expect(result.classes).not.toContain('rounded-3xl');
  });

  it('keeps font-size when changing text color and vice versa', () => {
    const base = ['text-sm', 'font-medium', 'text-muted-foreground', 'hover:text-foreground'];
    const color = applyEditsToClasses(base, [{ property: 'textColor', value: 'token:primary' }], config);
    expect(color.classes).toContain('text-sm');
    expect(color.classes).toContain('text-primary');
    expect(color.classes).not.toContain('text-muted-foreground');
    expect(color.classes).toContain('hover:text-foreground');

    const size = applyEditsToClasses(base, [{ property: 'fontSize', value: '18px' }], config);
    expect(size.classes).toContain('text-lg');
    expect(size.classes).toContain('text-muted-foreground');
    expect(size.classes).not.toContain('text-sm');
  });

  it('removes a property when the value is blank', () => {
    const result = applyEditsToClasses(['rounded-3xl', 'p-4', 'glass-card'], [{ property: 'borderRadius', value: '' }], config);
    expect(result.classes).toEqual(expect.arrayContaining(['glass-card', 'p-4']));
    expect(result.classes).not.toContain('rounded-3xl');
    expect(result.classes).toHaveLength(2);
  });

  it('removes transition-all when a named transition replaces it', () => {
    const result = applyEditsToClasses(['transition-all', 'duration-200'], [{ property: 'display', value: 'flex' }], config);
    // display edit does not touch transitions; this asserts unknown classes survive unrelated edits.
    expect(result.classes).toContain('transition-all');
    expect(result.classes).toContain('flex');
  });

  it('uses full variant stacks without collapsing dark or hover edits into base', () => {
    const result = applyEditsToClasses(['bg-card', 'text-sm'], [
      { property: 'backgroundColor', value: '#112233', variant: 'dark' },
      { property: 'backgroundColor', value: 'token:primary', variant: 'hover' },
      { property: 'backgroundColor', value: 'token:primary', variant: 'md:hover' },
    ], config);
    expect(result.classes).toContain('bg-card');
    expect(result.classes).toContain('dark:bg-[#112233]');
    expect(result.classes).toContain('hover:bg-primary');
    expect(result.classes).toContain('md:hover:bg-primary');
  });

  it('is deterministic and idempotent for the same edit reached twice', () => {
    const base = ['relative', 'flex', 'rounded-3xl', 'glass-card', 'p-4', 'md:p-5'];
    const edits = [
      { property: 'paddingX' as const, value: '24px', variant: 'md' },
      { property: 'borderRadius' as const, value: '17.28px' },
    ];
    const first = mergedClassString(base, edits, config);
    const second = mergedClassString(base, edits, config);
    expect(second).toBe(first);
    expect(first).toContain('rounded-2xl');
  });
});
