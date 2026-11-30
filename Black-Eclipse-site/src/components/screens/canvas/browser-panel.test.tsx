import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrowserPanelView } from './browser-panel';

function render(overrides: Partial<Parameters<typeof BrowserPanelView>[0]> = {}): string {
  return renderToStaticMarkup(
    <BrowserPanelView
      url={null}
      input="http://127.0.0.1:3000"
      error={null}
      loading={false}
      frameKey={0}
      projectPreview={null}
      onInput={() => {}}
      onOpen={() => {}}
      onReload={() => {}}
      onOpenExternal={() => {}}
      {...overrides}
    />,
  );
}

describe('BrowserPanelView', () => {
  it('explains the empty state and the loopback restriction', () => {
    const html = render();
    expect(html).toContain('No preview is running');
    expect(html).toContain('Only 127.0.0.1 / localhost is allowed');
    expect(html).toContain('aria-label="Preview URL"');
  });

  it('frames a loopback preview in a sandbox without same-origin', () => {
    const html = render({ url: 'http://127.0.0.1:3000/' });
    expect(html).toContain('<iframe');
    expect(html).toContain('src="http://127.0.0.1:3000/"');
    expect(html).toContain('sandbox="allow-scripts allow-forms allow-popups"');
    expect(html).not.toContain('allow-same-origin');
    expect(html).toContain('referrerPolicy="no-referrer"');
  });

  it('shows a refusal and the detected project preview', () => {
    const html = render({ error: 'Only 127.0.0.1 / localhost previews are allowed.', projectPreview: 'http://127.0.0.1:5173/app' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Project preview');
    expect(html).toContain('127.0.0.1:5173/app');
  });
});
