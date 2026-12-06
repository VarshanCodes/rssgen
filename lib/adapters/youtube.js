import { fetchText } from '../fetcher.js';
import { parseFeed } from '../feedparse.js';

const FEEDS = 'https://www.youtube.com/feeds/videos.xml';

/** YouTube still publishes official feeds; we only need the channel ID. */
export async function youtube(u) {
  let feedUrl;
  const channel = u.pathname.match(/^\/channel\/(UC[\w-]{22})/)?.[1];
  const list = u.searchParams.get('list');
  const user = u.pathname.match(/^\/user\/([^/]+)/)?.[1];

  if (u.pathname.startsWith('/playlist') && list) feedUrl = `${FEEDS}?playlist_id=${encodeURIComponent(list)}`;
  else if (channel) feedUrl = `${FEEDS}?channel_id=${channel}`;
  else if (user) feedUrl = `${FEEDS}?user=${encodeURIComponent(user)}`;
  else {
    // @handle, /c/name, a video link, youtu.be/... -> read the page to find the channel ID
    const page = await fetchText(u.href, { headers: { cookie: 'CONSENT=YES+1; SOCS=CAI' } });
    const id =
      page.text.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/)?.[1] ||
      page.text.match(/"(?:channelId|externalId|browseId)":"(UC[\w-]{22})"/)?.[1];
    if (!id) throw new Error('Could not find the YouTube channel ID on that page');
    feedUrl = `${FEEDS}?channel_id=${id}`;
  }

  const r = await fetchText(feedUrl);
  const feed = parseFeed(r.text, r.url);
  for (const it of feed.items) {
    it.html = `<p><a href="${it.link}"><img src="${it.image}" alt="" style="max-width:100%"></a></p><p><a href="${it.link}">▶ Watch on YouTube</a></p>${it.html || ''}`;
  }
  feed.source = 'official YouTube feed';
  return feed;
}
