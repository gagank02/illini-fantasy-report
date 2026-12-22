import { describe, expect, it } from 'vitest';
import { cardPath, isShareReady, reportPath } from '../src/lib/share-ready';

const SITE = 'https://example.pages.dev';
const res = (ok: boolean, body = '', type = 'text/html') => ({
  ok,
  headers: { get: (n: string) => (n === 'content-type' ? type : null) },
  text: async () => body,
});
const page = `<meta property="og:image" content="${SITE}/og/2026/week-14.png" />`;

describe('reportPath', () => {
  it('maps a report file to its page', () => {
    expect(reportPath('src/content/reports/2026/week-14.md')).toBe('/reports/2026/week-14');
    expect(cardPath('/reports/2026/week-14')).toBe('/og/2026/week-14.png');
  });
  it('ignores other files', () => {
    expect(reportPath('src/content/reports/README.md')).toBeUndefined();
    expect(reportPath('src/data/players.json')).toBeUndefined();
  });
});

describe('isShareReady', () => {
  it('is ready when the page names its card and the card is a PNG', async () => {
    const f = async (u: string) => (u.includes('/og/') ? res(true, '', 'image/png') : res(true, page));
    expect(await isShareReady(SITE, '/reports/2026/week-14', f)).toBe(true);
  });
  it('is not ready while the page 404s (deploy not finished)', async () => {
    expect(await isShareReady(SITE, '/reports/2026/week-14', async () => res(false))).toBe(false);
  });
  it('is not ready when the card is missing', async () => {
    const f = async (u: string) => (u.includes('/og/') ? res(false, '', 'text/html') : res(true, page));
    expect(await isShareReady(SITE, '/reports/2026/week-14', f)).toBe(false);
  });
  it('is not ready on a network error', async () => {
    expect(await isShareReady(SITE, '/reports/2026/week-14', async () => { throw new Error('reset'); })).toBe(false);
  });
});
