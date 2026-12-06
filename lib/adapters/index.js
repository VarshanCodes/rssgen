import { website } from './website.js';
import { youtube } from './youtube.js';
import { reddit } from './reddit.js';
import { bluesky } from './bluesky.js';
import { instagram } from './instagram.js';
import { facebook } from './facebook.js';
import { x } from './x.js';

const ROUTES = [
  [/^(youtube\.com|youtu\.be)$/, youtube, 'YouTube'],
  [/^(old\.)?reddit\.com$/, reddit, 'Reddit'],
  [/^bsky\.app$/, bluesky, 'Bluesky'],
  [/^instagram\.com$/, instagram, 'Instagram'],
  [/^(facebook\.com|fb\.com)$/, facebook, 'Facebook'],
  [/^(x\.com|twitter\.com)$/, x, 'X'],
];

export function normalizeUrl(raw) {
  raw = String(raw || '').trim();
  if (!raw) throw new Error('Please enter a URL');
  if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
  const u = new URL(raw);
  if (!u.hostname.includes('.')) throw new Error('That does not look like a web address');
  return u;
}

export async function generate(rawUrl, ctx) {
  const u = normalizeUrl(rawUrl);
  const host = u.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, '');
  const [, adapter, platform] = ROUTES.find(([re]) => re.test(host)) || [null, website, 'Website'];
  const feed = await adapter(u, ctx);
  feed.platform = platform;
  feed.link ||= u.href;
  feed.items = (feed.items || []).filter((it) => it.link).slice(0, ctx.limit);
  return feed;
}
