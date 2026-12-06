import http from 'node:http';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { generate } from './lib/adapters/index.js';
import { buildRss } from './lib/rss.js';
import { fetchRaw } from './lib/fetcher.js';
import { escapeHtml } from './lib/util.js';

const PORT = Number(process.env.PORT) || 3000;
const TTL = (Number(process.env.CACHE_MINUTES) || 15) * 60_000;
const ACCESS_KEY = process.env.ACCESS_KEY || '';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, '');

// Instagram/Facebook images refuse to load inside many readers, so they go through /img.
const PROXY_HOSTS = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i;

const cache = new Map(); // key -> { t, feed }
const inflight = new Map(); // key -> Promise

async function getFeed(url, opts) {
  const key = JSON.stringify([url, opts.limit, opts.full, opts.mode]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit.feed;
  if (inflight.has(key)) return inflight.get(key);
  const p = generate(url, opts)
    .then((feed) => {
      cache.set(key, { t: Date.now(), feed });
      if (cache.size > 500) cache.delete(cache.keys().next().value);
      return feed;
    })
    .catch((e) => {
      if (hit) return hit.feed; // serve the last good copy if the site is temporarily failing
      throw e;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

function proxify(feed, base) {
  const wrap = (src) => {
    try {
      return PROXY_HOSTS.test(new URL(src).hostname) ? `${base}/img?u=${encodeURIComponent(src)}` : src;
    } catch {
      return src;
    }
  };
  const items = feed.items.map((it) => ({
    ...it,
    image: it.image && wrap(it.image),
    html: it.html?.replace(/\b(src|poster)="([^"]+)"/g, (m, attr, s) => `${attr}="${escapeHtml(wrap(s.replaceAll('&amp;', '&')))}"`),
  }));
  return { ...feed, image: feed.image && wrap(feed.image), items };
}

function baseUrlOf(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

function optionsFrom(q) {
  return {
    limit: Math.max(1, Math.min(Number(q.get('limit')) || 20, 50)),
    full: q.get('full') === '0' ? false : q.get('full') === '1' ? true : undefined,
    mode: q.get('mode') === 'scrape' ? 'scrape' : 'auto',
  };
}

function send(res, status, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'content-type': type, ...extra });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, 'http://x');
  const q = reqUrl.searchParams;
  const base = baseUrlOf(req);
  const needsKey = ['/feed', '/api/preview'].includes(reqUrl.pathname);

  if (needsKey && ACCESS_KEY && q.get('key') !== ACCESS_KEY) return send(res, 401, 'Missing or wrong access key');

  try {
    switch (reqUrl.pathname) {
      case '/':
      case '/index.html':
        return send(res, 200, await readFile(new URL('./public/index.html', import.meta.url)), 'text/html; charset=utf-8');

      case '/feed': {
        const target = q.get('url');
        if (!target) return send(res, 400, 'Add ?url=https://... to the address');
        const feed = proxify(await getFeed(target, optionsFrom(q)), base);
        const xml = buildRss(feed, base + req.url);
        return send(res, 200, xml, 'application/rss+xml; charset=utf-8', { 'cache-control': 'public, max-age=300' });
      }

      case '/api/preview': {
        const opts = optionsFrom(q);
        const feed = proxify(await getFeed(q.get('url'), opts), base);
        return send(
          res,
          200,
          JSON.stringify({
            title: feed.title,
            link: feed.link,
            image: feed.image,
            platform: feed.platform,
            source: feed.source,
            items: feed.items.map((it) => ({
              title: it.title,
              link: it.link,
              image: it.image,
              date: it.date,
              hasContent: Boolean(it.html && it.html.length > 50),
            })),
          }),
          'application/json',
        );
      }

      case '/api/status':
        return send(
          res,
          200,
          JSON.stringify({
            keyRequired: Boolean(ACCESS_KEY),
            publicUrl: PUBLIC_URL || null,
            instagramToken: Boolean(process.env.INSTAGRAM_ACCESS_TOKEN),
            instagramSession: Boolean(process.env.INSTAGRAM_SESSIONID),
            facebookToken: Boolean(process.env.FB_PAGE_ACCESS_TOKEN),
            xToken: Boolean(process.env.X_BEARER_TOKEN),
            nitter: Boolean(process.env.NITTER_URL),
            rssBridge: Boolean(process.env.RSSBRIDGE_URL),
          }),
          'application/json',
        );

      case '/img': {
        const src = q.get('u') || '';
        let host;
        try {
          host = new URL(src).hostname;
        } catch {}
        if (!host || !PROXY_HOSTS.test(host)) return send(res, 400, 'Image host not allowed');
        // Pass Range through so video players can seek.
        const range = req.headers.range;
        const r = await fetchRaw(src, { accept: 'image/*,video/*', timeout: 30000, headers: range ? { range } : {} });
        const type = r.headers.get('content-type') || '';
        if (!r.ok || !/^(image|video)\//.test(type)) return send(res, 502, 'Media unavailable');
        const out = { 'content-type': type, 'cache-control': 'public, max-age=604800', 'accept-ranges': 'bytes' };
        for (const h of ['content-length', 'content-range']) if (r.headers.get(h)) out[h] = r.headers.get(h);
        res.writeHead(r.status, out);
        return Readable.fromWeb(r.body).pipe(res);
      }

      default:
        return send(res, 404, 'Not found');
    }
  } catch (e) {
    console.error(`[${reqUrl.pathname}] ${q.get('url') || ''}: ${e.message}`);
    const status = /not allowed|enter a URL|not look like/i.test(e.message) ? 400 : 502;
    if (reqUrl.pathname.startsWith('/api/')) return send(res, status, JSON.stringify({ error: e.message }), 'application/json');
    return send(res, status, `Could not build the feed: ${e.message}`);
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use — rssgen is probably already running. Close the other window first.\n`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, () => {
  console.log(`\nRSS generator running:\n  http://localhost:${PORT}`);
  for (const nets of Object.values(os.networkInterfaces())) {
    for (const n of nets || []) if (n.family === 'IPv4' && !n.internal) console.log(`  http://${n.address}:${PORT}   (other devices on your Wi-Fi)`);
  }
  if (ACCESS_KEY) console.log('  Access key is ON — feed URLs include ?key=...');
  console.log('');
});
