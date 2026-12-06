import { fetchJson } from '../fetcher.js';
import { escapeHtml, socialTextToHtml, titleFromText, parseDate } from '../util.js';
import { viaRssBridge, viaRssHub } from './bridge.js';

const RESERVED = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'direct', 'tv']);
const tagUrl = (t) => `https://www.instagram.com/explore/tags/${encodeURIComponent(t)}/`;
const userUrl = (u) => `https://www.instagram.com/${u}/`;

function postHtml(caption, images, isVideo, link) {
  let html = images.map((src) => `<p><img src="${escapeHtml(src)}" alt="" style="max-width:100%"></p>`).join('');
  if (isVideo) html += `<p><a href="${link}">▶ Watch video on Instagram</a></p>`;
  return html + `<p>${socialTextToHtml(caption, { hashtagUrl: tagUrl, mentionUrl: userUrl })}</p>`;
}

/** Official Instagram API (your own Business/Creator account). */
async function viaGraphApi(username, ctx) {
  const token = process.env.INSTAGRAM_ACCESS_TOKEN;
  const fields = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,username,children{media_url,media_type,thumbnail_url}';
  const data = await fetchJson(
    `https://graph.instagram.com/me/media?fields=${fields}&limit=${Math.min(ctx.limit, 50)}&access_token=${encodeURIComponent(token)}`,
  );
  if (data.error) throw new Error(data.error.message);
  const items = (data.data || []).map((m) => {
    const kids = m.children?.data?.length ? m.children.data : [m];
    const images = kids.map((k) => (k.media_type === 'VIDEO' ? k.thumbnail_url : k.media_url)).filter(Boolean);
    return {
      title: titleFromText(m.caption) || (m.media_type === 'VIDEO' ? '🎬 Video' : '📷 Photo'),
      link: m.permalink,
      guid: m.id,
      date: parseDate(m.timestamp),
      author: m.username,
      image: images[0] || null,
      html: postHtml(m.caption, images, m.media_type === 'VIDEO', m.permalink),
    };
  });
  return { title: `@${username} on Instagram`, link: userUrl(username), items, source: 'official Instagram API' };
}

/** Instagram's own web endpoint for public profiles. Works without login only sometimes. */
function sessionCookie() {
  const sid = (process.env.INSTAGRAM_SESSIONID || '').trim().replace(/^"|"$/g, '');
  if (!sid) return null;
  const uid = decodeURIComponent(sid).split(':')[0];
  return /^\d+$/.test(uid) ? `sessionid=${sid}; ds_user_id=${uid}` : `sessionid=${sid}`;
}

/** Try the web endpoint, then the mobile-app endpoint (often allowed when the web one is rate-limited). */
async function fetchProfile(username) {
  const q = `/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`;
  const cookie = sessionCookie();
  const attempts = [
    {
      name: 'web',
      url: `https://www.instagram.com${q}`,
      headers: {
        'x-ig-app-id': '936619743392459',
        'x-asbd-id': '129477',
        'x-requested-with': 'XMLHttpRequest',
        referer: userUrl(username),
        origin: 'https://www.instagram.com',
        ...(cookie && { cookie }),
      },
    },
    {
      name: 'app',
      url: `https://i.instagram.com${q}`,
      headers: {
        'user-agent': 'Instagram 337.0.0.0.77 Android (33/13; 420dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; en_US; 609318498)',
        'x-ig-app-id': '567067343352427',
        ...(cookie && { cookie }),
      },
    },
  ];
  const errors = [];
  for (const a of attempts) {
    try {
      const data = await fetchJson(a.url, { headers: a.headers });
      if (data?.data?.user || data?.status === 'ok') return data;
      errors.push(`${a.name}: ${data?.message || 'empty response'}`);
    } catch (e) {
      errors.push(`${a.name}: ${e.message}`);
    }
  }
  throw new Error(errors.join(', '));
}

async function viaWeb(username, ctx) {
  const data = await fetchProfile(username);
  const user = data?.data?.user;
  if (!user) throw new Error('profile not found or not public');
  if (user.is_private) throw new Error('this account is private');

  const items = (user.edge_owner_to_timeline_media?.edges || []).slice(0, ctx.limit).map(({ node: n }) => {
    const caption = n.edge_media_to_caption?.edges?.[0]?.node?.text || '';
    const kids = n.edge_sidecar_to_children?.edges?.map((e) => e.node) || [n];
    const images = kids.map((k) => k.display_url).filter(Boolean);
    const link = `https://www.instagram.com/p/${n.shortcode}/`;
    return {
      title: titleFromText(caption) || (n.is_video ? '🎬 Video' : '📷 Photo'),
      link,
      guid: n.id,
      date: parseDate(n.taken_at_timestamp),
      author: user.full_name || username,
      image: images[0] || n.thumbnail_src || null,
      html: postHtml(caption, images, n.is_video, link),
    };
  });
  if (!items.length) throw new Error('Instagram returned no posts (it often hides posts from logged-out visitors)');
  return {
    title: `${user.full_name || username} (@${username}) on Instagram`,
    link: userUrl(username),
    description: user.biography || '',
    image: user.profile_pic_url_hd || user.profile_pic_url || null,
    items,
    source: sessionCookie() ? 'Instagram (with your session)' : 'Instagram web (public)',
  };
}

export async function instagram(u, ctx) {
  const username = u.pathname.split('/').filter(Boolean)[0];
  if (!username || RESERVED.has(username)) {
    throw new Error('Paste an Instagram profile URL, like https://www.instagram.com/natgeo/');
  }
  const env = process.env;
  const errors = [];
  if (env.INSTAGRAM_ACCESS_TOKEN && (!env.INSTAGRAM_USERNAME || env.INSTAGRAM_USERNAME.toLowerCase() === username.toLowerCase())) {
    try {
      return await viaGraphApi(username, ctx);
    } catch (e) {
      errors.push(`official API: ${e.message}`);
    }
  }
  if (env.RSSHUB_URL) {
    try {
      return await viaRssHub(`/instagram/user/${encodeURIComponent(username)}`, ctx);
    } catch (e) {
      errors.push(`RSSHub: ${e.message}`);
    }
  }
  try {
    return await viaWeb(username, ctx);
  } catch (e) {
    errors.push(`public profile: ${e.message}`);
  }
  if (env.RSSBRIDGE_URL) {
    try {
      return await viaRssBridge('InstagramBridge', { context: 'Username', u: username, media_type: 'all' });
    } catch (e) {
      errors.push(`RSS-Bridge: ${e.message}`);
    }
  }
  throw new Error(`Instagram blocked the request (${errors.join('; ')}). See README → Instagram for ways around this.`);
}
