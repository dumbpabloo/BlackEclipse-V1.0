import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BundleImportResult } from './plugins-screen';

describe('BundleImportResult', () => {
  it('reports what was installed, what stays inert, and what needs activation', () => {
    const html = renderToStaticMarkup(
      <BundleImportResult
        result={{
          installed: 'zipped-review',
          bundle: { id: 'zipped-review', name: 'Zipped review', version: '1.0.0', fileCount: 3, skills: ['review'] },
          mcpServersConfigured: ['review-tools'],
        }}
      />,
    );
    expect(html).toContain('Installed Zipped review v1.0.0 (zipped-review)');
    expect(html).toContain('3 file(s)');
    expect(html).toContain('skills: review');
    expect(html).toContain('MCP (disabled): review-tools');
    expect(html).toContain('stay inert until enabled/selected');
  });

  it('lists draft skills with an explicit Activate action', () => {
    const html = renderToStaticMarkup(
      <BundleImportResult
        result={{
          installed: 'review-bundle',
          bundle: { id: 'review-bundle', name: 'Review bundle', version: '2.0.0', fileCount: 4, skills: ['review-financials'] },
          mcpServersConfigured: [],
          skillsInstalled: [{ id: 'review-financials', status: 'draft' }],
          skillsSkipped: [{ folder: 'bad', reason: 'content scan quarantined this skill' }],
        }}
        onActivate={() => {}}
      />,
    );
    expect(html).toContain('Skills pending activation');
    expect(html).toContain('review-financials');
    expect(html).toContain('draft');
    expect(html).toContain('Activate');
    expect(html).toContain('1 skill(s) skipped');
    expect(html).toContain('content scan quarantined');
  });

  it('omits empty skill and MCP segments', () => {
    const html = renderToStaticMarkup(
      <BundleImportResult
        result={{
          installed: 'plain',
          bundle: { id: 'plain', name: 'Plain', version: '0.1.0', fileCount: 1, skills: [] },
          mcpServersConfigured: [],
        }}
      />,
    );
    expect(html).not.toContain('skills:');
    expect(html).not.toContain('MCP (disabled)');
  });
});
