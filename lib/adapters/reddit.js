import { fetchText } from '../fetcher.js';
import { parseFeed } from '../feedparse.js';

/** Reddit has official RSS for subreddits, users and the front page. */
export async function reddit(u) {
  const path = u.pathname.replace(/\/+$/, '').replace(/\.rss$/, '');
  const qs = u.search || '';
  const tries = [`https://www.reddit.com${path}/.rss${qs}`, `https://old.reddit.com${path}/.rss${qs}`];
  let lastErr;
  for (const t of tries) {
    try {
      const r = await fetchText(t, { headers: { 'user-agent': 'rssgen/1.0 (personal RSS reader)' } });
      const feed = parseFeed(r.text, r.url);
      feed.source = 'official Reddit feed';
      return feed;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(
    `Reddit refused the request (${lastErr?.message}). Reddit limits logged-out access and sometimes blocks a network for a while — try again later.`,
  );
}
