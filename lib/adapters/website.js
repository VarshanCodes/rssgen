import * as cheerio from 'cheerio';
import { JSDOM, VirtualConsole } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { fetchText } from '../fetcher.js';
import { parseFeed, looksLikeFeed } from '../feedparse.js';
import { absolutize, absolutizeHtml, htmlToText, mapLimit, parseDate, toArr } from '../util.js';

const COMMON_FEED_PATHS = ['/feed', '/rss', '/feed.xml', '/rss.xml', '/atom.xml', '/index.xml', '/blog/rss.xml', '/feed/'];
const BAD_PATH =
  /\/(tag|tags|category|categories|topics?|author|authors|page|search|login|log-in|signin|sign-in|signup|sign-up|register|account|cart|checkout|privacy|terms|cookies?|about|about-us|contact|careers|jobs|feed|rss|wp-login\.php|subscribe|newsletter|help|faq)(\/|$)|\.(jpe?g|png|gif|webp|svg|pdf|zip|mp3|mp4|xml|css|js)$/i;

export async function website(url, ctx) {
  const page = await fetchText(url);

  // The URL is already a feed: just normalize it (and add missing images).
  if (looksLikeFeed(page.text, page.contentType)) {
    const feed = parseFeed(page.text, page.url);
    feed.source = 'existing feed';
    await enrichItems(feed.items.slice(0, ctx.limit), ctx);
    return feed;
  }

  const $ = cheerio.load(page.text);

  if (ctx.mode !== 'scrape') {
    const feed = await findSiteFeed($, page.url);
    if (feed) {
      await enrichItems(feed.items.slice(0, ctx.limit), ctx);
      return feed;
    }
  }
  return scrape($, page, ctx);
}

async function tryFeed(feedUrl) {
  const r = await fetchText(feedUrl, { timeout: 10000, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' });
  if (!looksLikeFeed(r.text, r.contentType)) throw new Error('not a feed');
  const feed = parseFeed(r.text, r.url);
  if (!feed.items.length) throw new Error('empty feed');
  feed.source = `discovered feed (${r.url})`;
  return feed;
}

async function findSiteFeed($, base) {
  const basePath = new URL(base).pathname.replace(/\/$/, '');
  const declared = [];
  $('link[rel~="alternate"], link[rel~="feed"]').each((_, el) => {
    const type = $(el).attr('type') || '';
    const title = $(el).attr('title') || '';
    if (!/rss|atom|feed\+json|xml/i.test(type) || /json/i.test(type) || /comment/i.test(title)) return;
    const href = absolutize($(el).attr('href'), base);
    if (href) declared.push(href);
  });
  // Prefer a feed that belongs to the section the user pasted (e.g. /blog -> /blog/feed).
  declared.sort((a, b) => Number(new URL(b).pathname.startsWith(basePath || '/x')) - Number(new URL(a).pathname.startsWith(basePath || '/x')));

  for (const f of [...new Set(declared)].slice(0, 3)) {
    try {
      return await tryFeed(f);
    } catch {}
  }

  // No declared feed: probe common locations in parallel.
  const origin = new URL(base).origin;
  const guesses = [...new Set([...(basePath ? [`${basePath}/feed`, `${basePath}/rss`, `${basePath}/rss.xml`] : []), ...COMMON_FEED_PATHS])];
  try {
    return await Promise.any(guesses.map((p) => tryFeed(origin + p)));
  } catch {
    return null;
  }
}

function jsonLdArticle($) {
  const nodes = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).text());
      for (const d of toArr(data)) nodes.push(d, ...toArr(d['@graph']));
    } catch {}
  });
  return (
    nodes.find((n) => toArr(n?.['@type']).some((t) => /Article|BlogPosting|Posting|NewsArticle|Report/i.test(t))) ||
    nodes.find((n) => n?.datePublished) ||
    {}
  );
}

function ldImage(img) {
  const first = toArr(img)[0];
  return typeof first === 'string' ? first : first?.url || null;
}

/** Fetch one article page: title, main image, date, author, summary and the readable article body. */
export async function extractArticle(url) {
  const r = await fetchText(url, { timeout: 12000 });
  const $ = cheerio.load(r.text);
  const meta = (n) => $(`meta[property="${n}"]`).attr('content') || $(`meta[name="${n}"]`).attr('content') || null;
  const ld = jsonLdArticle($);

  const image = meta('og:image') || meta('og:image:url') || meta('og:image:secure_url') || meta('twitter:image') || meta('twitter:image:src') || ldImage(ld.image);
  const date =
    meta('article:published_time') || ld.datePublished || meta('og:published_time') || meta('date') || meta('pubdate') ||
    $('time[datetime]').first().attr('datetime');
  const author = meta('author') || toArr(ld.author)[0]?.name || meta('article:author');

  let html = null;
  try {
    $('script, style, noscript, svg, iframe').remove();
    const dom = new JSDOM($.html(), { url: r.url, virtualConsole: new VirtualConsole() });
    const art = new Readability(dom.window.document, { charThreshold: 250 }).parse();
    dom.window.close();
    if (art?.content && (art.textContent || '').trim().length > 150) html = absolutizeHtml(art.content, r.url);
  } catch {}

  return {
    url: r.url,
    title: meta('og:title') || ld.headline || $('title').first().text().trim() || null,
    image: absolutize(image, r.url),
    date: parseDate(date),
    author: author && !/^https?:/.test(author) ? author : null,
    summary: meta('og:description') || meta('description') || ld.description || null,
    html,
  };
}

/** Feed items with no image (or, with full=1, short content) get it from the article page. */
async function enrichItems(items, ctx) {
  const needs = items.filter(
    (it) => /^https?:/.test(it.link) && (!it.image || (ctx.full && htmlToText(it.html).length < 600)),
  );
  await mapLimit(needs.slice(0, 20), 4, async (it) => {
    const art = await extractArticle(it.link);
    if (!it.image && art.image) it.image = art.image;
    if (!it.date && art.date) it.date = art.date;
    if (ctx.full && art.html && htmlToText(art.html).length > htmlToText(it.html).length) it.html = art.html;
  });
}

function sameSite(a, b) {
  const strip = (h) => h.replace(/^www\./, '');
  const x = strip(a), y = strip(b);
  return x === y || x.endsWith('.' + y) || y.endsWith('.' + x);
}

function looksLikeArticlePath(path) {
  const segs = path.split('/').filter(Boolean);
  const last = segs[segs.length - 1] || '';
  return /\/(19|20)\d\d\/\d{1,2}\//.test(path) || last.split('-').length >= 4 || /\d{5,}/.test(last) || (segs.length >= 2 && last.length >= 25);
}

async function scrape($, page, ctx) {
  const base = page.url;
  const baseUrl = new URL(base);
  const cands = new Map();
  let order = 0;

  const add = (href, title, score, img) => {
    const abs = absolutize(href, base);
    if (!abs) return;
    const u = new URL(abs);
    u.hash = '';
    if (!/^https?:$/.test(u.protocol) || !sameSite(u.hostname, baseUrl.hostname)) return;
    if (u.pathname === '/' || u.href === base || u.pathname === baseUrl.pathname || BAD_PATH.test(u.pathname)) return;
    const c = cands.get(u.href) || { url: u.href, title: '', score: 0, order: order++, img: null };
    c.score += score;
    title = (title || '').replace(/\s+/g, ' ').trim();
    if (title && title.length > c.title.length && title.length < 250) c.title = title;
    if (!c.img && img) c.img = absolutize(img, base);
    cands.set(u.href, c);
  };
  const imgIn = ($el) => {
    const im = $el.find('img').first();
    return im.attr('data-src') || im.attr('src') || null;
  };

  $('header, footer, nav, aside, [role="navigation"], [role="banner"], [role="contentinfo"]').remove();

  $('article').each((_, el) => {
    const $a = $(el);
    const h = $a.find('h1 a[href], h2 a[href], h3 a[href], h4 a[href]').first();
    const a = h.length ? h : $a.find('a[href]').first();
    if (a.length) add(a.attr('href'), a.text() || $a.find('h1,h2,h3,h4').first().text(), 3, imgIn($a));
  });
  $('h1 a[href], h2 a[href], h3 a[href], h4 a[href]').each((_, el) => {
    add($(el).attr('href'), $(el).text(), 2, imgIn($(el).closest('li, div')));
  });
  $('a[href]').has('h1, h2, h3, h4').each((_, el) => {
    add($(el).attr('href'), $(el).find('h1,h2,h3,h4').first().text(), 2, imgIn($(el)));
  });
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    const abs = absolutize(href, base);
    if (abs && looksLikeArticlePath(new URL(abs).pathname)) add(href, $(el).text(), 2, imgIn($(el)));
  });

  const picked = [...cands.values()].filter((c) => c.score >= 2).sort((a, b) => a.order - b.order).slice(0, ctx.limit);
  if (!picked.length) {
    throw new Error(
      'No posts found on this page. Paste the page that lists the posts (like /blog or /news). Sites that load posts with JavaScript only cannot be read.',
    );
  }

  const details = await mapLimit(picked, 4, (c) => extractArticle(c.url));
  const items = picked.map((c, i) => {
    const d = details[i] || {};
    return {
      title: d.title || c.title || c.url,
      link: d.url || c.url,
      guid: c.url,
      date: d.date || null,
      author: d.author || null,
      image: d.image || c.img,
      summary: d.summary || null,
      html: ctx.full === false ? null : d.html,
    };
  });
  if (items.every((it) => it.date)) items.sort((a, b) => b.date - a.date);

  const meta = (n) => $(`meta[property="${n}"]`).attr('content') || $(`meta[name="${n}"]`).attr('content');
  return {
    title: meta('og:site_name') || $('title').first().text().trim() || baseUrl.hostname,
    link: base,
    description: meta('og:description') || meta('description') || '',
    image: absolutize(meta('og:image'), base),
    source: 'scraped from page',
    items,
  };
}
