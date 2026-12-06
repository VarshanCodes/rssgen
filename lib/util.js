import * as cheerio from 'cheerio';

export const toArr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

/** Text value of a parsed XML node (string, number, {#text}, or array of those). */
export function txt(v) {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v).trim();
  if (Array.isArray(v)) return txt(v[0]);
  if (typeof v === 'object') return txt(v['#text']);
  return '';
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function htmlToText(html) {
  if (!html) return '';
  html = String(html).replace(/<br\s*\/?>|<\/(p|div|li|h\d|blockquote)>/gi, (m) => m + ' ');
  return cheerio.load(`<div>${html}</div>`).root().text().replace(/\s+/g, ' ').trim();
}

export function truncate(s, n) {
  s = String(s || '').trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

export function absolutize(href, base) {
  if (!href) return null;
  try {
    return new URL(href.trim(), base).href;
  } catch {
    return null;
  }
}

/** Plain social-media text -> HTML with line breaks, clickable links, hashtags and mentions. */
export function socialTextToHtml(text, { hashtagUrl, mentionUrl } = {}) {
  let h = escapeHtml(text || '');
  h = h.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  if (hashtagUrl) h = h.replace(/(^|[\s(])#([\p{L}\p{N}_]+)/gu, (m, pre, tag) => `${pre}<a href="${hashtagUrl(tag)}">#${tag}</a>`);
  if (mentionUrl) h = h.replace(/(^|[\s(])@([\w.]+)/g, (m, pre, u) => `${pre}<a href="${mentionUrl(u)}">@${u}</a>`);
  return h.replace(/\n/g, '<br>');
}

/** First line of text, shortened — used as the title of social posts. */
export function titleFromText(text, n = 90) {
  const line = String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  return truncate(line, n);
}

export function firstImageInHtml(html, base) {
  if (!html) return null;
  const $ = cheerio.load(html);
  let found = null;
  $('img').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src');
    if (src && !src.startsWith('data:') && !/pixel|1x1|spacer|feedburner|gravatar|emoji/i.test(src)) {
      found = absolutize(src, base);
      return false;
    }
  });
  return found;
}

/** Make links/images in an HTML fragment absolute and un-lazy lazy-loaded images. */
export function absolutizeHtml(html, base) {
  if (!html) return html;
  const $ = cheerio.load(html, null, false);
  $('img').each((_, el) => {
    const $el = $(el);
    const src = $el.attr('data-src') || $el.attr('data-lazy-src') || $el.attr('src');
    const abs = absolutize(src, base);
    if (abs) $el.attr('src', abs);
    $el.removeAttr('srcset').removeAttr('data-src').removeAttr('data-lazy-src').removeAttr('loading');
  });
  $('a[href]').each((_, el) => {
    const abs = absolutize($(el).attr('href'), base);
    if (abs) $(el).attr('href', abs);
  });
  $('script, style, iframe, form').remove();
  return $.html();
}

export function parseDate(v) {
  if (v == null || v === '') return null;
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : new Date(v);
  return isNaN(d) ? null : d;
}

/** Run fn over items with at most `limit` in flight. Results keep input order; failures become null. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length).fill(null);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch {
        out[idx] = null;
      }
    }
  });
  await Promise.all(workers);
  return out;
}
