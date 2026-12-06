import { fetchJson } from '../fetcher.js';
import { escapeHtml, socialTextToHtml, titleFromText, parseDate } from '../util.js';

/** Bluesky has a free public API, no login needed. */
export async function bluesky(u, ctx) {
  const actor = u.pathname.match(/^\/profile\/([^/]+)/)?.[1];
  if (!actor) throw new Error('Paste a Bluesky profile URL, like https://bsky.app/profile/name.bsky.social');

  const api = 'https://public.api.bsky.app/xrpc';
  const [profile, data] = await Promise.all([
    fetchJson(`${api}/app.bsky.actor.getProfile?actor=${encodeURIComponent(actor)}`).catch(() => ({})),
    fetchJson(`${api}/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(actor)}&limit=${Math.min(ctx.limit, 100)}&filter=posts_no_replies`),
  ]);

  const items = (data.feed || []).map(({ post, reason }) => {
    const handle = post.author.handle;
    const rkey = post.uri.split('/').pop();
    const link = `https://bsky.app/profile/${handle}/post/${rkey}`;
    const text = post.record?.text || '';
    const embed = post.embed || {};
    const media = embed.media || embed;
    const images = (media.images || []).map((i) => i.fullsize);
    if (media.thumbnail) images.push(media.thumbnail);

    let html = socialTextToHtml(text, {
      hashtagUrl: (t) => `https://bsky.app/hashtag/${encodeURIComponent(t)}`,
      mentionUrl: (m) => `https://bsky.app/profile/${m}`,
    });
    html += images.map((src) => `<p><img src="${escapeHtml(src)}" alt="" style="max-width:100%"></p>`).join('');
    if (media.playlist) html += `<p><a href="${link}">▶ Watch video</a></p>`;
    const ext = embed.external || media.external;
    if (ext) {
      html += `<blockquote><a href="${escapeHtml(ext.uri)}"><b>${escapeHtml(ext.title || ext.uri)}</b></a><br>${escapeHtml(ext.description || '')}</blockquote>`;
      if (!images.length && ext.thumb) images.push(ext.thumb);
    }
    // Quoted post (plain quote, or quote + media)
    const quoted = embed.$type?.includes('record#view') ? embed.record : embed.record?.record;
    if (quoted?.value?.text != null && quoted.author) {
      const qLink = `https://bsky.app/profile/${quoted.author.handle}/post/${quoted.uri.split('/').pop()}`;
      const qImgs = (quoted.embeds?.[0]?.images || quoted.embeds?.[0]?.media?.images || []).map((i) => i.fullsize);
      html += `<blockquote><a href="${qLink}"><b>${escapeHtml(quoted.author.displayName || quoted.author.handle)}</b></a><br>${socialTextToHtml(quoted.value.text)}${qImgs
        .map((s) => `<br><img src="${escapeHtml(s)}" alt="" style="max-width:100%">`)
        .join('')}</blockquote>`;
      if (!images.length && qImgs.length) images.push(qImgs[0]);
    }
    const repost = reason?.$type?.includes('reasonRepost');
    return {
      title: (repost ? `🔁 ${post.author.displayName || handle}: ` : '') + (titleFromText(text) || (images.length ? '📷 Photo' : 'Post')),
      link,
      guid: post.uri,
      date: parseDate(post.record?.createdAt || post.indexedAt),
      author: post.author.displayName || handle,
      image: images[0] || null,
      html,
    };
  });

  return {
    title: `${profile.displayName || actor} (@${profile.handle || actor}) on Bluesky`,
    link: `https://bsky.app/profile/${actor}`,
    description: profile.description || '',
    image: profile.avatar || null,
    source: 'Bluesky public API',
    items,
  };
}
