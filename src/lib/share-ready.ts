// Tells when a newly merged report is safe to share. Chat apps fetch a link's preview once and keep it, so a
// link shared before Cloudflare finishes deploying shows no preview, even after the page goes live.

/** 'src/content/reports/2026/week-14.md' → '/reports/2026/week-14'. Other paths → undefined. */
export function reportPath(file: string): string | undefined {
  const m = /^src\/content\/reports\/(\d{4})\/(week-\d+)\.md$/.exec(file);
  return m ? `/reports/${m[1]}/${m[2]}` : undefined;
}

/** The card a report page points its preview at; see ReportLayout.astro and src/pages/og. */
export const cardPath = (path: string) => path.replace(/^\/reports\//, '/og/') + '.png';

type Fetch = (url: string) => Promise<{ ok: boolean; headers: { get(name: string): string | null }; text(): Promise<string> }>;

/** True once the live page names its card and the card is served as a PNG, as a chat app's fetcher sees them. */
export async function isShareReady(site: string, path: string, fetcher: Fetch = fetch): Promise<boolean> {
  const card = new URL(cardPath(path), site).href;
  // A cache-busting query, so a CDN copy from before the deploy never counts.
  const bust = `?ready=${Date.now()}`;
  try {
    const page = await fetcher(new URL(path, site).href + bust);
    if (!page.ok || !(await page.text()).includes(`<meta property="og:image" content="${card}"`)) return false;
    const img = await fetcher(card + bust);
    return img.ok && img.headers.get('content-type')?.startsWith('image/png') === true;
  } catch {
    return false;
  }
}
