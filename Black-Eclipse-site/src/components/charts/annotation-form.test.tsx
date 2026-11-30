import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AnnotationFormView } from './annotation-form';
import { draftForm } from '@/lib/charts/annotation-picker';

function render(overrides: Partial<Parameters<typeof AnnotationFormView>[0]> = {}): string {
  return renderToStaticMarkup(
    <AnnotationFormView
      form={draftForm(212.5, '2026-11-25')}
      summary="212.5 on 2026-11-25"
      error={null}
      saving={false}
      onChange={() => {}}
      onSubmit={() => {}}
      onCancel={() => {}}
      {...overrides}
    />,
  );
}

describe('AnnotationFormView', () => {
  it('shows the clicked price, the source field and the opinion escape hatch', () => {
    const html = render();
    expect(html).toContain('Annotate 212.5 on 2026-11-25');
    expect(html).toContain('Source');
    expect(html).toContain('This is my opinion');
    expect(html).toContain('Save annotation');
    expect(html).toContain('value="212.5"');
  });

  it('asks for a low/high for a zone and a date for a marker', () => {
    const zone = render({ form: { ...draftForm(200), kind: 'zone' } });
    expect(zone).toContain('Low');
    expect(zone).toContain('High');

    const marker = render({ form: { ...draftForm(200, '2026-11-25'), kind: 'marker' } });
    expect(marker).toContain('Date');
    expect(marker).toContain('value="2026-11-25"');
  });

  it('renders a validation error next to the actions', () => {
    const html = render({ error: 'Cite a source, or mark this as an opinion.' });
    expect(html).toContain('Cite a source');
    expect(html).toContain('text-rose-300');
  });

  it('disables the save action while saving', () => {
    const html = render({ saving: true });
    expect(html).toContain('disabled');
  });
});
