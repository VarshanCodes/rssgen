/**
 * Builds docs/hackathons.xml: Instagram posts from the accounts in feeds.config.json that mention
 * a keyword. Images are saved into docs/images so they never expire. Posts already collected are
 * kept, so a run where Instagram blocks us never empties the feed.
 *
 * Needs an RSSHub at RSSHUB_URL (default http://localhost:1200).
 * Test overrides: FEED_ACCOUNTS=a,b  FEED_KEYWORDS=x,y  (comma separated)
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { parseFeed } from '../lib/feedparse.js';
import { buildRss } from '../lib/rss.js';
import { escapeHtml, htmlToText } from '../lib/util.js';
import { BROWSER_UA } from '../lib/fetcher.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = process.env.FEED_OUT_DIR ? path.resolve(process.env.FEED_OUT_DIR) : path.join(ROOT, 'docs');
const IMG_DIR = path.join(OUT, 'images');
const STATE = path.join(OUT, 'items.json');

const cfg = JSON.parse(await fs.readFile(path.join(ROOT, 'feeds.config.json'), 'utf8'));
const list = (env, fallback) => (env != null ? env.split(',') : fallback).map((s) => s.trim()).filter(Boolean);
// accounts.txt: one Instagram link or username per line (easy to edit on github.com).
const fromTxt = await fs
  .readFile(path.join(ROOT, 'accounts.txt'), 'utf8')
  .then((t) => t.split(/\r?\n/).filter((l) => !l.trim().startsWith('#')))
  .catch(() => []);
const toUsername = (a) =>
  a.trim().replace(/^@/, '').replace(/^(https?:\/\/)?(www\.|m\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').toLowerCase();
const accounts = [
  ...new Set(
    list(process.env.FEED_ACCOUNTS, [...cfg.accounts, ...fromTxt])
      .map(toUsername)
      .filter((a) => /^[a-z0-9._]{1,30}$/.test(a)),
  ),
];
const keywords = list(process.env.FEED_KEYWORDS, cfg.keywords).map((k) => k.toLowerCase());
const RSSHUB = (process.env.RSSHUB_URL || 'http://localhost:1200').replace(/\/$/, '');
const SITE = cfg.siteUrl.replace(/\/$/, '');
const FEED_FILE = cfg.feedFile || 'hackathons.xml';
const MAX = cfg.maxItems || 100;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

async function loadState() {
  try {
    return JSON.parse(await fs.readFile(STATE, 'utf8'));
  } catch {
    return [];
  }
}

async function fetchAccount(account) {
  const res = await fetch(`${RSSHUB}/instagram/user/${encodeURIComponent(account)}`, { signal: AbortSignal.timeout(120_000) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${htmlToText(text).slice(0, 160)}`);
  return parseFeed(text, `https://www.instagram.com/${account}/`);
}

async function saveImage(url, guid) {
  const res = await fetch(url, { headers: { 'user-agent': BROWSER_UA }, signal: AbortSignal.timeout(60_000) });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !type.startsWith('image/')) throw new Error(`image HTTP ${res.status} ${type}`);
  const ext = { 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[type.split(';')[0]] || 'jpg';
  const name = `${crypto.createHash('sha1').update(guid).digest('hex').slice(0, 16)}.${ext}`;
  await fs.writeFile(path.join(IMG_DIR, name), Buffer.from(await res.arrayBuffer()));
  return name;
}

/** Caption only: Instagram's own image/video links expire, so they are removed. */
function captionHtml(html) {
  const $ = cheerio.load(html || '', null, false);
  $('img, video, source, iframe, picture').remove();
  return $.html().replace(/(<br\s*\/?>\s*){3,}/g, '<br><br>').trim();
}

function matches(it) {
  if (!keywords.length) return true;
  const text = `${it.title} ${htmlToText(it.html)}`.toLowerCase();
  return keywords.some((k) => text.includes(k));
}

async function main() {
  if (!accounts.length) {
    log('No accounts in feeds.config.json yet — nothing to do.');
  }
  await fs.mkdir(IMG_DIR, { recursive: true });
  const items = await loadState();
  const known = new Set(items.map((i) => i.guid));
  const report = [];

  for (const [n, account] of accounts.entries()) {
    if (n) await sleep(4000); // be gentle with Instagram
    try {
      const feed = await fetchAccount(account);
      const fresh = feed.items.filter((it) => matches(it) && !known.has(it.guid || it.link));
      for (const it of fresh) {
        const guid = it.guid || it.link;
        const remote = it.image || it.html?.match(/poster="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
        let image = null;
        if (remote) {
          try {
            image = await saveImage(remote, guid);
          } catch (e) {
            log(`  ! ${account}: could not save image (${e.message})`);
          }
        }
        items.push({
          guid,
          account,
          title: it.title,
          link: it.link,
          date: (it.date || new Date()).toISOString(),
          caption: captionHtml(it.html),
          image,
        });
        known.add(guid);
      }
      report.push(`✅ @${account}: ${feed.items.length} posts read, ${fresh.length} new hackathon posts`);
    } catch (e) {
      report.push(`⚠️ @${account}: ${e.message}`);
    }
  }

  items.sort((a, b) => new Date(b.date) - new Date(a.date));
  const kept = items.slice(0, MAX);

  // Remove images of posts that fell off the end.
  const used = new Set(kept.map((i) => i.image).filter(Boolean));
  for (const f of await fs.readdir(IMG_DIR)) if (!used.has(f)) await fs.unlink(path.join(IMG_DIR, f));

  const feed = {
    title: cfg.title,
    link: SITE,
    description: cfg.description,
    items: kept.map((i) => {
      const img = i.image ? `${SITE}/images/${i.image}` : null;
      return {
        title: i.title,
        link: i.link,
        guid: i.guid,
        date: new Date(i.date),
        author: `@${i.account}`,
        image: img,
        html:
          (img ? `<p><img src="${escapeHtml(img)}" alt="" style="max-width:100%"></p>` : '') +
          `<p>${i.caption}</p><p>Posted by <a href="https://www.instagram.com/${i.account}/">@${escapeHtml(i.account)}</a> · <a href="${escapeHtml(i.link)}">View on Instagram</a></p>`,
      };
    }),
  };

  await fs.writeFile(STATE, JSON.stringify(kept, null, 1));
  await fs.writeFile(path.join(OUT, FEED_FILE), buildRss(feed, `${SITE}/${FEED_FILE}`));
  await fs.writeFile(path.join(OUT, '.nojekyll'), '');
  await fs.writeFile(
    path.join(OUT, 'index.html'),
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(cfg.title)}</title></head>` +
      `<body style="font-family:system-ui;max-width:720px;margin:40px auto;padding:0 16px"><h1>${escapeHtml(cfg.title)}</h1>` +
      `<p>RSS feed: <a href="${FEED_FILE}">${escapeHtml(`${SITE}/${FEED_FILE}`)}</a></p><p>${kept.length} posts · updated ${new Date().toUTCString()}</p></body></html>\n`,
  );

  const summary = [`Feed has ${kept.length} posts`, ...report].join('\n');
  log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, summary.replace(/\n/g, '\n\n') + '\n');
}

await main();
