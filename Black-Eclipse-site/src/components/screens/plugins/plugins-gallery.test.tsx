import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { PluginsGalleryView } from './plugins-gallery';
import type { RegistryEntry, RegistryPreview } from '@/lib/harness/clients/plugins-browser';

function entry(overrides: Partial<RegistryEntry> = {}): RegistryEntry {
  return {
    id: 'eclipse.research-pack',
    name: 'Research Pack',
    version: '1.0.0',
    description: 'Source records and filings.',
    publisher: 'Eclipse',
    category: 'research',
    tags: [],
    permissions: ['read'],
    verified: 'unsigned',
    trust: 'unsigned',
    ...overrides,
  };
}

function preview(overrides: Partial<RegistryPreview> = {}): RegistryPreview {
  return {
    id: 'eclipse.research-pack',
    name: 'Research Pack',
    version: '1.0.0',
    publisher: 'Eclipse',
    description: 'Source records and filings.',
    category: 'research',
    tags: [],
    permissions: ['read'],
    verification: 'unsigned',
    checksum: null,
    downloadUrl: null,
    installable: false,
    registry: 'Eclipse bundled gallery',
    bundled: true,
    installedVersion: null,
    upToDate: false,
    files: 0,
    manifest: null,
    ...overrides,
  };
}

function render(overrides: Partial<Parameters<typeof PluginsGalleryView>[0]> = {}): string {
  return renderToStaticMarkup(
    <PluginsGalleryView
      entries={[]}
      query=""
      bundled={false}
      loading={false}
      error={null}
      review={null}
      installingId={null}
      onQuery={() => {}}
      onReview={() => {}}
      onInstall={() => {}}
      onCloseReview={() => {}}
      {...overrides}
    />,
  );
}

describe('plugin gallery', () => {
  it('lists entries with publisher, version and permission count', () => {
    const html = render({ entries: [entry()] });
    expect(html).toContain('Research Pack');
    expect(html).toContain('v1.0.0');
    expect(html).toContain('Eclipse');
    expect(html).toContain('1 permission(s)');
    expect(html).toContain('>Review<');
  });

  it('marks the offline gallery and explains an empty search', () => {
    expect(render({ bundled: true, entries: [entry()] })).toContain('offline');
    expect(render({ entries: [] })).toContain('No entries match that search.');
  });

  it('shows the review dialog with files, permissions and a checksum note', () => {
    const html = render({ review: preview({ files: 3, installable: true }) });
    expect(html).toContain('aria-label="Review plugin"');
    expect(html).toContain('3 file(s)');
    expect(html).toContain('bundle verified by checksum');
    expect(html).toContain('Permissions: read');
    expect(html).toContain('Install (disabled)');
  });

  it('refuses an install for a listing-only bundled entry', () => {
    const html = render({ review: preview() });
    expect(html).toContain('no download URL');
    expect(html).toContain('Bundled catalogue entry');
    expect(html).toMatch(/disabled=""/);
  });

  it('surfaces an error instead of hiding it', () => {
    const html = render({ error: 'registry unreachable' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('registry unreachable');
  });
});
