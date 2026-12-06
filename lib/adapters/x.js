import { fetchJson, fetchText } from '../fetcher.js';
import { parseFeed } from '../feedparse.js';
import { escapeHtml, socialTextToHtml, titleFromText, parseDate } from '../util.js';

const RESERVED = new Set(['home', 'i', 'search', 'explore', 'notifications', 'messages', 'settings', 'intent', 'hashtag']);
const fmt = (text) =>
  socialTextToHtml(text, {
    hashtagUrl: (t) => `https://x.com/hashtag/${encodeURIComponent(t)}`,
    mentionUrl: (m) => `https://x.com/${m}`,
  });

function tweetItem(username, id, text, date, images, author) {
  text = (text || '').replace(/\s*https:\/\/t\.co\/\w+$/, '');
  const link = `https://x.com/${username}/status/${id}`;
  return {
    title: titleFromText(text) || (images.length ? '📷 Photo' : 'Post'),
    link,
    guid: id,
    date: parseDate(date),
    author,
    image: images[0] || null,
    html: `<p>${fmt(text)}</p>` + images.map((s) => `<p><img src="${escapeHtml(s)}" alt="" style="max-width:100%"></p>`).join(''),
  };
}

/** Official X API v2 (needs a paid-tier bearer token for useful read limits). */
async function viaApi(username, ctx) {
  const headers = { authorization: `Bearer ${process.env.X_BEARER_TOKEN}` };
  const user = await fetchJson(`https://api.x.com/2/users/by/username/${encodeURIComponent(username)}?user.fields=name,profile_image_url,description`, { headers });
  if (!user.data) throw new Error(user.detail || user.title || 'user not found');
  const q = new URLSearchParams({
    max_results: String(Math.max(5, Math.min(ctx.limit, 100))),
    exclude: 'replies',
    'tweet.fields': 'created_at,note_tweet,attachments',
    expansions: 'attachments.media_keys',
    'media.fields': 'url,preview_image_url,type',
  });
  const data = await fetchJson(`https://api.x.com/2/users/${user.data.id}/tweets?${q}`, { headers });
  if (!data.data && data.errors) throw new Error(data.errors[0]?.message || 'API error');
  const media = new Map((data.includes?.media || []).map((m) => [m.media_key, m.url || m.preview_image_url]));
  const items = (data.data || []).map((t) =>
    tweetItem(username, t.id, t.note_tweet?.text || t.text, t.created_at, (t.attachments?.media_keys || []).map((k) => media.get(k)).filter(Boolean), user.data.name),
  );
  return {
    title: `${user.data.name} (@${username}) on X`,
    link: `https://x.com/${username}`,
    description: user.data.description || '',
    image: user.data.profile_image_url || null,
    items,
    source: 'official X API',
  };
}

/** A Nitter instance you trust (NITTER_URL) — it already serves RSS. */
async function viaNitter(username) {
  const base = process.env.NITTER_URL.replace(/\/$/, '');
  const r = await fetchText(`${base}/${encodeURIComponent(username)}/rss`);
  const feed = parseFeed(r.text, r.url);
  if (!feed.items.length) throw new Error('no posts');
  const host = new URL(base).host;
  for (const it of feed.items) it.link = it.link.replace(host, 'x.com').replace(/#m$/, '');
  feed.link = `https://x.com/${username}`;
  feed.source = 'Nitter';
  return feed;
}

/** X's embed-timeline endpoint. No key needed, but often rate-limited and may show older/top posts. */
async function viaSyndication(username, ctx) {
  const r = await fetchText(`https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(username)}`, {
    headers: { referer: 'https://platform.twitter.com/' },
  });
  const json = r.text.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
  if (!json) throw new Error('unexpected response');
  const entries = JSON.parse(json)?.props?.pageProps?.timeline?.entries || [];
  const tweets = entries.filter((e) => e.type === 'tweet' && e.content?.tweet).map((e) => e.content.tweet);
  if (!tweets.length) throw new Error('no posts returned (rate-limited or blocked)');
  const items = tweets
    .map((t) => {
      const media = t.extended_entities?.media || t.entities?.media || [];
      return tweetItem(t.user?.screen_name || username, t.id_str, t.full_text || t.text, t.created_at, media.map((m) => m.media_url_https).filter(Boolean), t.user?.name);
    })
    .sort((a, b) => (b.date || 0) - (a.date || 0))
    .slice(0, ctx.limit);
  const user = tweets[0].user || {};
  return {
    title: `${user.name || username} (@${username}) on X`,
    link: `https://x.com/${username}`,
    description: user.description || '',
    image: user.profile_image_url_https || null,
    items,
    source: 'X embed timeline (best effort)',
  };
}

export async function x(u, ctx) {
  const username = u.pathname.split('/').filter(Boolean)[0];
  if (!username || RESERVED.has(username.toLowerCase())) throw new Error('Paste an X profile URL, like https://x.com/NASA');
  const errors = [];
  if (process.env.X_BEARER_TOKEN) {
    try {
      return await viaApi(username, ctx);
    } catch (e) {
      errors.push(`official API: ${e.message}`);
    }
  }
  if (process.env.NITTER_URL) {
    try {
      return await viaNitter(username);
    } catch (e) {
      errors.push(`Nitter: ${e.message}`);
    }
  }
  try {
    return await viaSyndication(username, ctx);
  } catch (e) {
    errors.push(`embed timeline: ${e.message}`);
  }
  throw new Error(`X blocked the request (${errors.join('; ')}). See README → X for options.`);
}
