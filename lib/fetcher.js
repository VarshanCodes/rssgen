import dns from 'node:dns/promises';
import net from 'node:net';

export const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateIp(v6.slice(7));
  return v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}

/** Refuse to fetch local/private network addresses (protects your network when the server is public). */
export async function assertPublicUrl(raw) {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http and https URLs are supported');
  if (process.env.ALLOW_PRIVATE_URLS === '1') return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) throw new Error('Local addresses are not allowed');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('Private network addresses are not allowed');
  return url;
}

/**
 * `trusted: true` skips the private-address check. Use it only for addresses that come from .env
 * (RSSHUB_URL, RSSBRIDGE_URL, NITTER_URL), never for URLs a visitor typed in.
 */
export async function fetchRaw(url, { headers = {}, timeout = 15000, accept, trusted = false } = {}) {
  if (!trusted) await assertPublicUrl(url);
  const res = await fetch(url, {
    headers: {
      'user-agent': BROWSER_UA,
      'accept-language': 'en-US,en;q=0.9',
      accept: accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      ...headers,
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout),
  });
  return res;
}

export async function fetchText(url, opts = {}) {
  const res = await fetchRaw(url, opts);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
    err.status = res.status;
    throw err;
  }
  return { text: await res.text(), url: res.url || url, contentType: res.headers.get('content-type') || '' };
}

export async function fetchJson(url, opts = {}) {
  const r = await fetchText(url, { accept: 'application/json', ...opts });
  try {
    return JSON.parse(r.text);
  } catch {
    throw new Error(`Expected JSON from ${new URL(url).hostname} but got a web page (probably a login wall)`);
  }
}
