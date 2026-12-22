// Run by .github/workflows/share-ready.yml after a report merges to main:
// node scripts/share-ready.ts <added file> [...more]
// Waits for each new report's live page and preview card, then comments on the merged PR that the link is safe to
// share, mentioning whoever merged it. Comments once with a warning if the deploy isn't live within 20 minutes.
import { isShareReady, reportPath } from '../src/lib/share-ready.ts';

const SITE = 'https://illini-fantasy-report.pages.dev';
const TIMEOUT_MS = 20 * 60_000;
const POLL_MS = 20_000;
const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA } = process.env;

const paths = process.argv.slice(2).map(reportPath).filter((p): p is string => !!p);
if (!paths.length) {
  console.log('No new reports in this push.');
  process.exit(0);
}

async function gh(path: string, init?: RequestInit) {
  const res = await fetch(`https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: 'application/vnd.github+json', ...init?.headers },
  });
  if (!res.ok) throw new Error(`GitHub ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}

const start = Date.now();
const pending = new Set(paths);
while (pending.size && Date.now() - start < TIMEOUT_MS) {
  for (const p of pending) if (await isShareReady(SITE, p)) pending.delete(p);
  if (pending.size) await new Promise(r => setTimeout(r, POLL_MS));
}
const ready = paths.filter(p => !pending.has(p));
for (const p of ready) console.log(`Ready: ${SITE}${p}`);
for (const p of pending) console.log(`Not live after ${TIMEOUT_MS / 60_000} minutes: ${SITE}${p}`);

const [pr] = (await gh(`/commits/${GITHUB_SHA}/pulls`)) as { number: number; merged_by?: { login: string } }[];
if (!pr) {
  console.log('No pull request for this commit, so no comment.');
} else {
  const pull = (await gh(`/pulls/${pr.number}`)) as { merged_by?: { login: string } | null };
  const who = pull.merged_by?.login ? `@${pull.merged_by.login} ` : '';
  const body = [
    ...ready.map(p => `${who}This report is live, and its link preview is ready. Safe to share now:\n${SITE}${p}`),
    ...[...pending].map(
      p =>
        `${who}This report still isn't live ${TIMEOUT_MS / 60_000} minutes after merging, so don't share the link yet ` +
        `(it would show no preview). The Cloudflare Pages build may be stuck; check the deployment in the Cloudflare dashboard.\n${SITE}${p}`,
    ),
  ].join('\n\n');
  await gh(`/issues/${pr.number}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
  console.log(`Commented on #${pr.number}.`);
}
process.exit(pending.size ? 1 : 0);
