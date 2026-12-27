import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LifecyclePill, lifecycleTone } from './status-pill';

describe('LifecyclePill', () => {
  it('renders paused as muted cold storage, not an amber warning', () => {
    expect(lifecycleTone('paused')).toBe('muted');
    const html = renderToStaticMarkup(<LifecyclePill state="paused" />);
    expect(html).toContain('Paused');
    expect(html).not.toContain('amber');
  });

  it('keeps active green', () => {
    expect(lifecycleTone('active')).toBe('positive');
    const html = renderToStaticMarkup(<LifecyclePill state="active" />);
    expect(html).toContain('emerald');
  });
});
