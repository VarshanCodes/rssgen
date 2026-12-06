import { fetchJson } from '../fetcher.js';
import { escapeHtml, socialTextToHtml, titleFromText, parseDate } from '../util.js';
import { viaRssBridge } from './bridge.js';

function pageIdFrom(u) {
  const id = u.searchParams.get('id');
  if (id) return id;
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs[0] === 'pages') return segs.find((s) => /^\d+$/.test(s)) || segs[1];
  return segs[0];
}

/** Official Graph API: works for Facebook Pages you manage (Page access token). */
async function viaGraphApi(page, ctx) {
  const token = process.env.FB_PAGE_ACCESS_TOKEN;
  const fields = 'message,full_picture,permalink_url,created_time,attachments{media_type,media,title,description,url,subattachments}';
  const tryFetch = (who) =>
    fetchJson(`https://graph.facebook.com/v21.0/${encodeURIComponent(who)}/posts?fields=${fields}&limit=${Math.min(ctx.limit, 50)}&access_token=${encodeURIComponent(token)}`);
  let data = await tryFetch(page).catch(() => null);
  if (!data || data.error) data = await tryFetch('me');
  if (data.error) throw new Error(data.error.message);

  const items = (data.data || []).map((p) => {
    const att = p.attachments?.data?.[0];
    const subs = att?.subattachments?.data || [];
    const images = [...new Set([p.full_picture, ...subs.map((s) => s.media?.image?.src)].filter(Boolean))];
    let html = images.map((src) => `<p><img src="${escapeHtml(src)}" alt="" style="max-width:100%"></p>`).join('');
    html += `<p>${socialTextToHtml(p.message || att?.description || '', { hashtagUrl: (t) => `https://www.facebook.com/hashtag/${encodeURIComponent(t)}` })}</p>`;
    if (att?.title && att?.url) html += `<blockquote><a href="${escapeHtml(att.url)}">${escapeHtml(att.title)}</a></blockquote>`;
    return {
      title: titleFromText(p.message) || att?.title || '📷 Post',
      link: p.permalink_url,
      guid: p.id,
      date: parseDate(p.created_time),
      image: images[0] || null,
      html,
    };
  });
  return { title: `${page} on Facebook`, link: `https://www.facebook.com/${page}`, items, source: 'official Facebook Graph API' };
}

export async function facebook(u, ctx) {
  const page = pageIdFrom(u);
  if (!page) throw new Error('Paste a Facebook Page URL, like https://www.facebook.com/NASA');
  const errors = [];
  if (process.env.FB_PAGE_ACCESS_TOKEN) {
    try {
      return await viaGraphApi(page, ctx);
    } catch (e) {
      errors.push(`official API: ${e.message}`);
    }
  }
  if (process.env.RSSBRIDGE_URL) {
    try {
      return await viaRssBridge('FacebookBridge', { context: 'User', u: page, media_type: 'all', limit: String(ctx.limit) });
    } catch (e) {
      errors.push(`RSS-Bridge: ${e.message}`);
    }
  }
  throw new Error(
    errors.length
      ? `Facebook could not be read (${errors.join('; ')}).`
      : 'Facebook does not show posts to logged-out visitors. Add FB_PAGE_ACCESS_TOKEN (for Pages you manage) or RSSBRIDGE_URL to .env — see README → Facebook.',
  );
}
