import { describe, expect, it } from 'vitest';
import {
  buildAnnotationPayload,
  validateAnnotationComment,
  draftForm,
  draftSummary,
  validateAnnotationForm,
} from './annotation-picker';

describe('annotation picker model', () => {
  it('seeds a draft from the clicked point', () => {
    const form = draftForm(212.5, '2026-11-25');
    expect(form).toMatchObject({ kind: 'line', price: '212.5', time: '2026-11-25', isOpinion: false });
    expect(draftForm(null).price).toBe('');
  });

  it('requires a source or an explicit opinion', () => {
    const form = { ...draftForm(200), price: '200' };
    expect(validateAnnotationForm(form)).toMatch(/Cite a source/);
    expect(validateAnnotationForm({ ...form, isOpinion: true })).toBeNull();
    expect(validateAnnotationForm({ ...form, source: '10-K' })).toBeNull();
  });

  it('validates each kind and the zone ordering', () => {
    expect(validateAnnotationForm({ ...draftForm(null), isOpinion: true })).toMatch(/line needs a price/);
    expect(validateAnnotationForm({
      ...draftForm(null), kind: 'zone', low: '220', high: '200', isOpinion: true,
    })).toMatch(/high must be above/);
    expect(validateAnnotationForm({
      ...draftForm(200), kind: 'marker', time: '', isOpinion: true,
    })).toMatch(/needs a date/);
    expect(validateAnnotationForm({ ...draftForm(200), note: 'x'.repeat(501), isOpinion: true }))
      .toMatch(/under 500/);
  });

  it('builds exactly the payload the store/API expects', () => {
    expect(buildAnnotationPayload({
      ...draftForm(200), kind: 'line', label: ' Resistance ', source: ' news ',
    })).toEqual({
      kind: 'line',
      payload: { price: 200 },
      label: 'Resistance',
      note: '',
      source: 'news',
      isOpinion: false,
    });
    expect(buildAnnotationPayload({
      ...draftForm(null), kind: 'zone', low: '180', high: '190', isOpinion: true,
    }).payload).toEqual({ low: 180, high: 190 });
    expect(buildAnnotationPayload({
      ...draftForm(195), kind: 'marker', time: '2026-11-20', isOpinion: true,
    }).payload).toEqual({ price: 195, time: '2026-11-20' });
  });

  it('summarises the draft for the toolbar', () => {
    expect(draftSummary(212.5, '2026-11-25')).toBe('212.5 on 2026-11-25');
    expect(draftSummary(212.5)).toBe('212.5');
    expect(draftSummary(null)).toBe('No price selected');
  });
});


describe('annotation comment validation', () => {
  it('requires text, a source or an explicit opinion', () => {
    expect(validateAnnotationComment({ body: '  ', source: 'x', isOpinion: false })).toMatch(/needs text/);
    expect(validateAnnotationComment({ body: 'ok', source: '', isOpinion: false })).toMatch(/Cite a source/);
    expect(validateAnnotationComment({ body: 'ok', source: '', isOpinion: true })).toBeNull();
    expect(validateAnnotationComment({ body: 'ok', source: '10-K', isOpinion: false })).toBeNull();
    expect(validateAnnotationComment({ body: 'x'.repeat(1_001), source: 'x', isOpinion: false }))
      .toMatch(/under 1,000/);
  });
});
