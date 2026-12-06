import { escapeHtml, htmlToText, truncate } from './util.js';

const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const clean = (s) => String(s ?? '').replace(INVALID_XML, '');
const esc = (s) => escapeHtml(clean(s));
const cdata = (s) => `<![CDATA[${clean(s).replaceAll(']]>', ']]]]><![CDATA[>')}]]>`;

function mimeOf(url) {
  const ext = (url.split('?')[0].match(/\.(\w+)$/) || [])[1]?.toLowerCase();
  return { png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif' }[ext] || 'image/jpeg';
}

function itemXml(it) {
  const img = it.image;
  let content = it.html || (it.summary ? `<p>${escapeHtml(it.summary)}</p>` : '');
  if (img && !content.includes(img) && !content.includes(escapeHtml(img))) {
    content = `<p><img src="${escapeHtml(img)}" alt="" style="max-width:100%;height:auto"></p>` + content;
  }
  const summary = it.summary || truncate(htmlToText(it.html), 500);
  const description = (img ? `<img src="${escapeHtml(img)}" alt="" style="max-width:100%;height:auto"><br>` : '') + escapeHtml(summary);
  const title = it.title || truncate(summary, 90) || 'Untitled';
  const guid = it.guid || it.link;

  return [
    '<item>',
    `<title>${esc(title)}</title>`,
    `<link>${esc(it.link)}</link>`,
    `<guid isPermaLink="${guid === it.link}">${esc(guid)}</guid>`,
    it.date ? `<pubDate>${it.date.toUTCString()}</pubDate>` : '',
    it.author ? `<dc:creator>${cdata(it.author)}</dc:creator>` : '',
    ...(it.categories || []).filter(Boolean).map((c) => `<category>${esc(c)}</category>`),
    `<description>${cdata(description)}</description>`,
    `<content:encoded>${cdata(content)}</content:encoded>`,
    img
      ? `<enclosure url="${esc(img)}" length="0" type="${mimeOf(img)}"/>` +
        `<media:content url="${esc(img)}" medium="image" type="${mimeOf(img)}"/>` +
        `<media:thumbnail url="${esc(img)}"/>`
      : '',
    '</item>',
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildRss(feed, selfUrl) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${esc(feed.title || feed.link)}</title>
<link>${esc(feed.link)}</link>
<description>${esc(feed.description || `Latest posts from ${feed.title || feed.link}`)}</description>
<atom:link href="${esc(selfUrl)}" rel="self" type="application/rss+xml"/>
<generator>rssgen</generator>
<lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
<ttl>15</ttl>
${feed.image ? `<image><url>${esc(feed.image)}</url><title>${esc(feed.title || feed.link)}</title><link>${esc(feed.link)}</link></image>` : ''}
${feed.items.map(itemXml).join('\n')}
</channel>
</rss>
`;
}
