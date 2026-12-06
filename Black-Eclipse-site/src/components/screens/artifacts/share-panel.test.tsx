import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChannelDeliveryView, CommentRow, ShareLinkRow, anchorLabel, shareExpiryLabel } from './share-panel';
import type { ShareCommentView, ShareLinkView } from '@/lib/harness/clients/shares-client';

const NOW = Date.parse('2026-11-29T12:00:00Z');

function link(overrides: Partial<ShareLinkView> = {}): ShareLinkView {
  return {
    id: 'shr_abc123',
    artifactId: 'art_1',
    name: 'Q3 review.pdf',
    allowComments: true,
    expiresAt: '2026-12-06T12:00:00Z',
    createdAt: '2026-11-29T12:00:00Z',
    revokedAt: null,
    accessCount: 3,
    ...overrides,
  };
}

function comment(overrides: Partial<ShareCommentView> = {}): ShareCommentView {
  return {
    id: 'cmt_1',
    shareId: 'shr_abc123',
    artifactId: 'art_1',
    anchorKind: 'pdf_page',
    anchor: { kind: 'pdf_page', page: 4 },
    body: 'Margin looks high here.',
    status: 'open',
    createdAt: '2026-11-29T12:00:00Z',
    ...overrides,
  };
}

describe('share panel pieces', () => {
  it('labels expiry honestly and never invents a date', () => {
    expect(shareExpiryLabel(link(), NOW)).toBe('Expires in 7 days');
    expect(shareExpiryLabel(link({ expiresAt: '2026-11-29T18:00:00Z' }), NOW)).toBe('Expires in 6 h');
    expect(shareExpiryLabel(link({ expiresAt: '2026-11-01T12:00:00Z' }), NOW)).toBe('Expired');
    expect(shareExpiryLabel(link({ revokedAt: '2026-11-29T13:00:00Z' }), NOW)).toBe('Revoked');
    expect(shareExpiryLabel(link({ expiresAt: 'not-a-date' }), NOW)).toBe('Unknown expiry');
  });

  it('names the comment anchor for every kind', () => {
    expect(anchorLabel(comment())).toBe('Page 4');
    expect(anchorLabel(comment({ anchorKind: 'chart_point', anchor: { series: 1, x: 2, y: 3 } })))
      .toBe('Chart (1, 2, 3)');
    expect(anchorLabel(comment({ anchorKind: 'html_element', anchor: { selector: '#chart' } })))
      .toBe('Element #chart');
  });

  it('renders a link with its state, opens and revoke action', () => {
    const html = renderToStaticMarkup(
      <ShareLinkRow
        share={link({ expiresAt: new Date(Date.now() + 7.5 * 86_400_000).toISOString() })}
        onRevoke={() => {}}
        onOpenComments={() => {}}
      />,
    );
    expect(html).toContain('shr_abc123');
    expect(html).toContain('Expires in');
    expect(html).toContain('3 opens');
    expect(html).toContain('Comments on');
    expect(html).toContain('Revoke');
  });

  it('hides revoke on a revoked link and shows the one-time token', () => {
    const revoked = renderToStaticMarkup(<ShareLinkRow share={link({ revokedAt: '2026-11-29T13:00:00Z' })} onRevoke={() => {}} />);
    expect(revoked).toContain('Revoked');
    expect(revoked).not.toContain('Revoke</button>');

    const withToken = renderToStaticMarkup(<ShareLinkRow share={link()} token="v1.abc.sig" onCopy={() => {}} />);
    expect(withToken).toContain('Copy once');
    expect(withToken).toContain('v1.abc.sig');
  });

  it('offers Send to chat only for an open comment, and marks a queued one', () => {
    const openHtml = renderToStaticMarkup(
      <ul><CommentRow comment={comment()} onQueue={() => {}} /></ul>,
    );
    expect(openHtml).toContain('Page 4');
    expect(openHtml).toContain('Margin looks high here.');
    expect(openHtml).toContain('Send to chat');

    const queuedHtml = renderToStaticMarkup(
      <ul><CommentRow comment={comment({ status: 'queued' })} onQueue={() => {}} /></ul>,
    );
    expect(queuedHtml).toContain('Queued');
    expect(queuedHtml).not.toContain('Send to chat');
  });
});


describe('channel delivery', () => {
  function delivery(overrides: Partial<Parameters<typeof ChannelDeliveryView>[0]> = {}) {
    return renderToStaticMarkup(
      <ChannelDeliveryView
        kind="slack"
        destination="C123"
        busy={false}
        result={null}
        error={null}
        onChange={() => {}}
        onSend={() => {}}
        {...overrides}
      />,
    );
  }

  it('offers the channel kinds and a destination', () => {
    const html = delivery();
    expect(html).toContain('Send to a channel');
    expect(html).toContain('Slack');
    expect(html).toContain('Discord');
    expect(html).toContain('Telegram');
    expect(html).toContain('channel / chat id');
    expect(html).toContain('HARNESS_SHARE_BASE_URL');
  });

  it('reports a sent URL or a provider refusal honestly', () => {
    const sent = delivery({ result: { success: true, url: 'https://eclipse.example/share/v1.x.y' } });
    expect(sent).toContain('Sent a fresh 7-day link');
    expect(sent).toContain('https://eclipse.example/share/v1.x.y');

    const failed = delivery({ result: { success: false, url: '', reason: 'provider rejected' } });
    expect(failed).toContain('Not sent: provider rejected');
  });

  it('disables Send for an empty destination or while sending', () => {
    expect(delivery({ destination: '' })).toContain('disabled');
    expect(delivery({ busy: true })).toContain('Sending?');
  });
});
