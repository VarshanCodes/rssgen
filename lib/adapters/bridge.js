import { fetchText } from '../fetcher.js';
import { parseFeed } from '../feedparse.js';

/**
 * Optional fallback: a self-hosted or public RSS-Bridge instance (https://github.com/RSS-Bridge/rss-bridge).
 * Set RSSBRIDGE_URL in .env, e.g. RSSBRIDGE_URL=http://localhost:3001
 */
export async function viaRssBridge(bridge, params) {
  const base = process.env.RSSBRIDGE_URL;
  if (!base) throw new Error('RSSBRIDGE_URL not set');
  const qs = new URLSearchParams({ action: 'display', bridge, format: 'Atom', ...params });
  const r = await fetchText(`${base.replace(/\/$/, '')}/?${qs}`, { timeout: 30000, trusted: true });
  const feed = parseFeed(r.text, r.url);
  if (!feed.items.length) throw new Error('RSS-Bridge returned no posts');
  feed.source = `RSS-Bridge (${bridge})`;
  return feed;
}

/**
 * Optional: a self-hosted RSSHub (https://github.com/DIYgod/RSSHub). Set RSSHUB_URL in .env,
 * e.g. RSSHUB_URL=http://localhost:1200. `route` is an RSSHub path like /instagram/user/natgeo.
 */
export async function viaRssHub(route, ctx) {
  const base = process.env.RSSHUB_URL;
  if (!base) throw new Error('RSSHUB_URL not set');
  const qs = ctx?.limit ? `?limit=${ctx.limit}` : '';
  const r = await fetchText(`${base.replace(/\/$/, '')}${route}${qs}`, { timeout: 90000, trusted: true });
  const feed = parseFeed(r.text, r.url);
  if (!feed.items.length) throw new Error('RSSHub returned no posts');
  for (const it of feed.items) {
    // Reels/videos: use the video's cover image as the post image.
    if (!it.image) it.image = it.html?.match(/poster="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&') || null;
  }
  feed.description = (feed.description || '').replace(/\s*-\s*Powered by RSSHub$/, '');
  feed.source = 'RSSHub';
  return feed;
}
