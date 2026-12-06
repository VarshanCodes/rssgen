import { XMLParser } from 'fast-xml-parser';
import { toArr, txt, absolutize, firstImageInHtml, htmlToText, parseDate, socialTextToHtml, escapeHtml } from './util.js';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  textNodeName: '#text',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  htmlEntities: true,
  isArray: (name) => ['item', 'entry', 'link', 'media:content', 'media:thumbnail', 'enclosure'].includes(name),
});

export function looksLikeFeed(text, contentType = '') {
  const head = String(text || '').slice(0, 3000).trimStart();
  if (/^<!doctype html|^<html/i.test(head)) return false;
  return /(rss|atom)\+xml/i.test(contentType) || /<(rss|feed|rdf:RDF)[\s>]/i.test(head);
}

const IMG_EXT = /\.(jpe?g|png|gif|webp|avif)(\?|$)/i;

function itemImage(e, html, base) {
  const group = e['media:group'] || {};
  const media = [...toArr(e['media:content']), ...toArr(group['media:content'])].filter(
    (m) => m['@url'] && (m['@medium'] === 'image' || /^image\//.test(m['@type'] || '') || IMG_EXT.test(m['@url'])),
  );
  const thumbs = [...toArr(e['media:thumbnail']), ...toArr(group['media:thumbnail'])].filter((t) => t['@url']);
  const enc = toArr(e.enclosure).find((x) => /^image\//.test(x['@type'] || '') || IMG_EXT.test(x['@url'] || ''));
  const raw =
    media[0]?.['@url'] || thumbs[0]?.['@url'] || enc?.['@url'] || e['itunes:image']?.['@href'] || txt(e.image?.url) || null;
  return raw ? absolutize(raw, base) : firstImageInHtml(html, base);
}

function itemFrom(e, base, isAtom) {
  let link;
  if (isAtom) {
    const links = toArr(e.link);
    const alt = links.find((l) => !l['@rel'] || l['@rel'] === 'alternate') || links[0];
    link = alt?.['@href'] || '';
  } else {
    link = txt(e.link);
    if (!link && /^https?:/.test(txt(e.guid))) link = txt(e.guid);
  }
  link = absolutize(link, base) || base;

  let html = txt(e['content:encoded']) || txt(e.content) || txt(e.description) || txt(e.summary);
  if (html && (e.content?.['@type'] === 'text' || e.summary?.['@type'] === 'text')) html = escapeHtml(html).replace(/\n/g, '<br>');
  if (!html) {
    const mdesc = txt(e['media:group']?.['media:description']) || txt(e['media:description']);
    if (mdesc) html = socialTextToHtml(mdesc);
  }

  const author = txt(e.author?.name) || txt(e['dc:creator']) || txt(e.author);
  return {
    title: htmlToText(txt(e.title)),
    link,
    guid: txt(e.guid) || txt(e.id) || link,
    date: parseDate(txt(e.pubDate) || txt(e.published) || txt(e.updated) || txt(e['dc:date'])),
    author,
    html,
    image: itemImage(e, html, link),
  };
}

/** Parse RSS 2.0, RSS 1.0 (RDF) or Atom into the common feed shape. */
export function parseFeed(xml, base) {
  const doc = parser.parse(xml);
  if (doc.feed) {
    const f = doc.feed;
    const links = toArr(f.link);
    const alt = links.find((l) => !l['@rel'] || l['@rel'] === 'alternate');
    return {
      title: htmlToText(txt(f.title)),
      link: absolutize(alt?.['@href'], base) || base,
      description: htmlToText(txt(f.subtitle)),
      image: absolutize(txt(f.logo) || txt(f.icon), base),
      items: toArr(f.entry).map((e) => itemFrom(e, base, true)),
    };
  }
  const ch = doc.rss?.channel || doc['rdf:RDF']?.channel;
  if (ch) {
    const items = toArr(doc.rss?.channel?.item || doc['rdf:RDF']?.item);
    return {
      title: htmlToText(txt(ch.title)),
      link: absolutize(txt(ch.link), base) || base,
      description: htmlToText(txt(ch.description)),
      image: absolutize(txt(ch.image?.url) || ch['itunes:image']?.['@href'], base),
      items: items.map((e) => itemFrom(e, base, false)),
    };
  }
  throw new Error('Not a valid RSS or Atom feed');
}
