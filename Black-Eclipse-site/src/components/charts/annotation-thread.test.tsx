import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AnnotationThreadView } from './annotation-thread';
import type { AnnotationComment } from '@/lib/charts/annotations-client';

function comment(overrides: Partial<AnnotationComment> = {}): AnnotationComment {
  return {
    id: 'anc_1',
    annotationId: 'ann_1',
    body: 'This level came from the 10-K.',
    source: '10-K p.42',
    isOpinion: false,
    createdAt: '2026-11-29T12:00:00Z',
    ...overrides,
  };
}

function render(overrides: Partial<Parameters<typeof AnnotationThreadView>[0]> = {}): string {
  return renderToStaticMarkup(
    <AnnotationThreadView
      comments={[comment()]}
      body=""
      source=""
      isOpinion={false}
      error={null}
      saving={false}
      onChange={() => {}}
      onSubmit={() => {}}
      onClose={() => {}}
      {...overrides}
    />,
  );
}

describe('AnnotationThreadView', () => {
  it('lists comments with their provenance', () => {
    const html = render({
      comments: [comment(), comment({ id: 'anc_2', body: 'My read.', source: '', isOpinion: true })],
    });
    expect(html).toContain('This level came from the 10-K.');
    expect(html).toContain('Source: 10-K p.42');
    expect(html).toContain('My read.');
    expect(html).toContain('Opinion');
  });

  it('shows an honest empty state and the add-comment form', () => {
    const html = render({ comments: [] });
    expect(html).toContain('No comments on this annotation yet.');
    expect(html).toContain('Add a comment about this annotation');
    expect(html).toContain('Source (or mark as opinion)');
    expect(html).toContain('This is my opinion');
    expect(html).toContain('Add comment');
  });

  it('renders validation errors and disables save while saving', () => {
    const invalid = render({ error: 'Cite a source, or mark this comment as an opinion.' });
    expect(invalid).toContain('Cite a source');
    expect(invalid).toContain('text-rose-300');

    const saving = render({ saving: true });
    expect(saving).toContain('disabled');
  });
});
