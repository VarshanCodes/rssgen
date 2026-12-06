/**
 * Builds docs/events/: hackathon and event listings collected from Unstop, KnowAFest and TechSnap,
 * as RSS feeds (all, by category, by state, by city, online) plus events.json.
 *
 * Only pages and endpoints that each site's robots.txt allows are read:
 *  - Unstop:    /api/public/opportunity/search-result (robots.txt allows /api/public/*)
 *  - KnowAFest: /feed.xml, plus each new event's page for location, dates and poster
 *  - TechSnap:  /hackathons and /events listings (schema.org data in the page), plus each new event's page
 * Event pages are read once (results are kept in docs/events/state.json) and a few seconds apart.
 *
 * Test overrides: EVENTS_SOURCES=unstop,knowafest,techsnap  EVENTS_DETAIL_LIMIT=5  FEED_OUT_DIR=somewhere
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';
import { parseFeed } from '../lib/feedparse.js';
import { buildRss } from '../lib/rss.js';
import { fetchText, fetchJson } from '../lib/fetcher.js';
import { escapeHtml, htmlToText, truncate } from '../lib/util.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const cfg = JSON.parse(await fs.readFile(path.join(ROOT, 'feeds.config.json'), 'utf8'));
const OUT_ROOT = process.env.FEED_OUT_DIR ? path.resolve(process.env.FEED_OUT_DIR) : path.join(ROOT, 'docs');
const OUT = path.join(OUT_ROOT, 'events');
const STATE = path.join(OUT, 'state.json');
const SITE = `${cfg.siteUrl.replace(/\/$/, '')}/events`;
const SOURCES = (process.env.EVENTS_SOURCES || 'unstop,knowafest,techsnap').split(',').map((s) => s.trim());
const DETAIL_LIMIT = Number(process.env.EVENTS_DETAIL_LIMIT || 80); // new event pages read per site per run
const FEED_MAX = 150; // items per feed file
const HACK_WORDS = cfg.keywords.map((k) => k.toLowerCase());

/** Personal contact details (coordinators' emails and phone numbers) stay on the event's own page. */
const scrub = (t) =>
  String(t || '')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email on event page]')
    .replace(/(\+?91[\s-]?)?(?<!\d)[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, '[phone on event page]');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const slug = (s) =>
  String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const date = (v) => {
  if (!v) return null;
  const d = new Date(String(v).replace(/ GMT([+-]\d{4})$/, '$1').replace(/^(\d{4}-\d\d-\d\d) (\d)/, '$1T$2'));
  return isNaN(d) ? null : d.toISOString();
};

// ---------- locations ----------
const STATES = {
  AP: 'Andhra Pradesh', AR: 'Arunachal Pradesh', AS: 'Assam', BR: 'Bihar', CT: 'Chhattisgarh', CG: 'Chhattisgarh', GA: 'Goa',
  GJ: 'Gujarat', HR: 'Haryana', HP: 'Himachal Pradesh', JH: 'Jharkhand', KA: 'Karnataka', KL: 'Kerala', MP: 'Madhya Pradesh',
  MH: 'Maharashtra', MN: 'Manipur', ML: 'Meghalaya', MZ: 'Mizoram', NL: 'Nagaland', OR: 'Odisha', OD: 'Odisha', PB: 'Punjab',
  RJ: 'Rajasthan', SK: 'Sikkim', TN: 'Tamil Nadu', TG: 'Telangana', TS: 'Telangana', TR: 'Tripura', UP: 'Uttar Pradesh',
  UK: 'Uttarakhand', UT: 'Uttarakhand', WB: 'West Bengal', DL: 'Delhi', CH: 'Chandigarh', JK: 'Jammu and Kashmir',
  LA: 'Ladakh', PY: 'Puducherry', AN: 'Andaman and Nicobar Islands', LD: 'Lakshadweep', DN: 'Dadra and Nagar Haveli and Daman and Diu',
};
const STATE_NAMES = new Map(Object.values(STATES).map((s) => [s.toLowerCase(), s]));
STATE_NAMES.set('orissa', 'Odisha').set('new delhi', 'Delhi').set('nct of delhi', 'Delhi').set('pondicherry', 'Puducherry');
const CITY_ALIASES = { bangalore: 'Bengaluru', madras: 'Chennai', bombay: 'Mumbai', gurgaon: 'Gurugram', 'new delhi': 'Delhi', calcutta: 'Kolkata', trichy: 'Tiruchirappalli', tiruchirapalli: 'Tiruchirappalli', pondicherry: 'Puducherry', cochin: 'Kochi', vizag: 'Visakhapatnam', 'delhi ncr': 'Delhi', ncr: 'Delhi', 'pune division': 'Pune', thiruvallur: 'Tiruvallur' };
const CITY_STATE = { Chennai: 'Tamil Nadu', Coimbatore: 'Tamil Nadu', Madurai: 'Tamil Nadu', Tiruchirappalli: 'Tamil Nadu', Salem: 'Tamil Nadu', Vellore: 'Tamil Nadu', Bengaluru: 'Karnataka', Mumbai: 'Maharashtra', Pune: 'Maharashtra', Hyderabad: 'Telangana', Kolkata: 'West Bengal', Delhi: 'Delhi', Gurugram: 'Haryana', Noida: 'Uttar Pradesh', Kochi: 'Kerala', Ahmedabad: 'Gujarat', Jaipur: 'Rajasthan' };
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (m) => m.toUpperCase());

function normState(s) {
  s = String(s || '').trim();
  if (!s) return '';
  return STATES[s.toUpperCase()] || STATE_NAMES.get(s.toLowerCase()) || titleCase(s);
}
function normCity(c) {
  c = String(c || '').trim().replace(/\s+/g, ' ');
  if (!c || /^(online|virtual|remote|india|na|n\/a|tbd|tba)$/i.test(c) || /\b(university|college|institute|campus)\b/i.test(c)) return '';
  return CITY_ALIASES[c.toLowerCase()] || titleCase(c);
}
function makeLocation({ city, state, country, mode }) {
  city = normCity(city);
  state = normState(state) || CITY_STATE[city] || '';
  if (state && city.toLowerCase() === state.toLowerCase() && !CITY_STATE[city]) city = '';
  return { city, state, country: country || (state ? 'India' : ''), mode: mode || (city || state ? 'offline' : 'online') };
}
function modeFromSchema(m) {
  if (/Online/i.test(m || '')) return 'online';
  if (/Mixed/i.test(m || '')) return 'hybrid';
  return m ? 'offline' : '';
}

// ---------- categories ----------
const CATEGORY_NAMES = {
  hackathon: 'Hackathons',
  'coding-contest': 'Coding Contests',
  competition: 'Competitions',
  workshop: 'Workshops',
  conference: 'Conferences & Summits',
  webinar: 'Webinars',
  meetup: 'Meetups',
  'tech-fest': 'Tech Fests & Symposiums',
  cultural: 'Cultural & Literary',
  training: 'Training & FDPs',
  other: 'Other Events',
};
const RULES = [
  ['hackathon', HACK_WORDS],
  ['coding-contest', ['coding contest', 'coding challenge', 'coding competition', 'competitive programming', 'code sprint', 'ctf', 'capture the flag']],
  ['workshop', ['workshop', 'bootcamp', 'hands-on', 'masterclass']],
  ['webinar', ['webinar', 'online session', 'live session']],
  ['conference', ['conference', 'summit', 'conclave', 'expo']],
  ['meetup', ['meetup', 'meet-up', 'community day', 'devfest', 'study jam']],
  ['tech-fest', ['symposium', 'techfest', 'tech fest', 'technical fest', 'technical event']],
  ['competition', ['competition', 'contest', 'challenge', 'quiz', 'case study', 'pitch', 'olympiad', 'paper presentation']],
  ['cultural', ['cultural', 'literary', 'debate', 'dance', 'music']],
  ['training', ['faculty development', 'fdp', 'training program', 'internship program', 'certification']],
];
const SOURCE_CATEGORIES = {
  hackathons: 'hackathon', competitions: 'competition', workshops: 'workshop', quizzes: 'competition',
  conferences: 'conference', summits: 'conference', webinar: 'webinar', 'technical events': 'tech-fest',
  'cultural events': 'cultural', 'literary events': 'cultural', 'management events': 'competition',
  'faculty development programs': 'training', 'training programs': 'training',
};
const ruleHits = (text) => {
  const t = ` ${String(text || '').toLowerCase()} `;
  return RULES.filter(([, words]) => words.some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}`, 'i').test(t))).map(([k]) => k);
};
/** The site's own category plus words in the title. The description is used only when those say nothing. */
function categorize(sourceCats, title, description) {
  const found = new Set();
  for (const c of sourceCats) {
    const k = SOURCE_CATEGORIES[String(c).toLowerCase()];
    if (k) found.add(k);
  }
  for (const k of ruleHits(title)) found.add(k);
  if (!found.size && ruleHits(description)[0]) found.add(ruleHits(description)[0]);
  if (found.has('hackathon')) found.delete('competition');
  if (found.size > 1) found.delete('tech-fest');
  if (!found.size) found.add('other');
  return [...found].sort((a, b) => Object.keys(CATEGORY_NAMES).indexOf(a) - Object.keys(CATEGORY_NAMES).indexOf(b));
}

// ---------- schema.org helpers ----------
function ldObjects(html) {
  const $ = cheerio.load(html);
  const out = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    out.push(o);
    walk(o['@graph']);
    if (o.itemListElement) walk(o.itemListElement.map((e) => e.item || e));
  };
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      walk(JSON.parse($(el).text()));
    } catch {}
  });
  return { objects: out, ogImage: $('meta[property="og:image"]').attr('content') || null };
}
const isEvent = (o) => [].concat(o['@type'] || []).some((t) => /Event$/.test(t));
function fromSchemaEvent(e) {
  const addr = e.location?.address || {};
  const loc = makeLocation({
    city: addr.addressLocality || (typeof e.location?.name === 'string' && e.location.name.length < 40 ? e.location.name : ''),
    state: addr.addressRegion,
    country: /^(IN|India)$/i.test(addr.addressCountry || '') ? 'India' : addr.addressCountry,
    mode: modeFromSchema(e.eventAttendanceMode),
  });
  return {
    title: e.name,
    link: e.url,
    start: date(e.startDate),
    end: date(e.endDate),
    organizer: [].concat(e.organizer || [])[0]?.name || '',
    image: [].concat(e.image || [])[0]?.url || [].concat(e.image || [])[0] || null,
    description: e.description || '',
    fee: e.offers && Number(e.offers.price) > 0 ? `${e.offers.priceCurrency === 'INR' ? '₹' : `${e.offers.priceCurrency || ''} `}${Number(e.offers.price)}` : '',
    ...loc,
  };
}

// ---------- sources ----------
async function unstop(state) {
  const out = [];
  for (const type of ['hackathons', 'competitions', 'workshops']) {
    for (let page = 1; page <= 3; page++) {
      const url = `https://unstop.com/api/public/opportunity/search-result?opportunity=${type}&page=${page}&per_page=30&oppstatus=open`;
      const j = await fetchJson(url, { timeout: 30000 });
      const list = j.data?.data || [];
      for (const d of list) {
        const a = d.address_with_country_logo || {};
        const r = d.regnRequirements || {};
        const region = String(d.region || '').toLowerCase();
        const prize = (d.prizes || []).map((p) => Number(p.cash)).filter((n) => n > 0).reduce((s, n) => s + n, 0);
        out.push({
          id: `unstop:${d.id}`,
          source: 'Unstop',
          title: d.title,
          link: d.seo_url || `https://unstop.com/${d.public_url}`,
          image: d.thumb || d.logoUrl2 || null,
          posted: date(d.approved_date) || date(d.updated_at),
          start: date(r.start_regn_dt),
          end: date(d.end_date),
          deadline: date(r.end_regn_dt),
          organizer: d.organisation?.name || '',
          description: htmlToText(d.details || ''),
          prize: prize ? `₹${prize.toLocaleString('en-IN')}` : '',
          team: r.max_team_size ? `${r.min_team_size || 1}–${r.max_team_size} members` : '',
          sourceCats: [type, d.subtype?.replace(/_/g, ' ')].filter(Boolean),
          ...makeLocation({ city: a.city, state: a.state, country: a.country?.name || a.country, mode: region === 'online' ? 'online' : region === 'hybrid' ? 'hybrid' : 'offline' }),
        });
      }
      if (list.length < 30) break;
      await sleep(1500);
    }
  }
  return out;
}

async function knowafest(state) {
  const { text } = await fetchText('https://www.knowafest.com/feed.xml', { timeout: 60000 });
  const feed = parseFeed(text, 'https://www.knowafest.com/');
  const cats = [...text.matchAll(/<link>([^<]+)<\/link>[\s\S]*?<category>([^<]+)<\/category>/g)].reduce((m, [, l, c]) => m.set(l.trim(), c), new Map());
  const out = [];
  let read = 0;
  for (const it of feed.items) {
    const id = `knowafest:${it.link}`;
    let detail = state.details[id];
    if (!detail && read < DETAIL_LIMIT) {
      read++;
      await sleep(1500);
      try {
        const { objects } = ldObjects((await fetchText(it.link, { timeout: 30000 })).text);
        const e = objects.find(isEvent);
        detail = state.details[id] = e ? fromSchemaEvent(e) : {};
      } catch (err) {
        log(`  ! KnowAFest ${it.link}: ${err.message}`);
      }
    }
    detail ||= {};
    out.push({
      id,
      source: 'KnowAFest',
      title: it.title,
      link: it.link,
      posted: it.date?.toISOString() || null,
      sourceCats: [cats.get(it.link)].filter(Boolean),
      mode: '',
      ...detail,
      description: detail.description || htmlToText(it.html),
      title: it.title,
      link: it.link,
    });
  }
  return out;
}

async function techsnap(state) {
  const out = [];
  let read = 0;
  for (const listing of ['hackathons', 'events']) {
    const { objects } = ldObjects((await fetchText(`https://techsnap.in/${listing}`, { timeout: 45000 })).text);
    for (const e of objects.filter(isEvent)) {
      const base = fromSchemaEvent(e);
      if (!base.link) continue;
      const id = `techsnap:${base.link}`;
      let detail = state.details[id];
      if (!detail && read < DETAIL_LIMIT) {
        read++;
        await sleep(1500);
        try {
          const page = ldObjects((await fetchText(base.link, { timeout: 30000 })).text);
          const ev = page.objects.find((o) => isEvent(o) && (o.url === base.link || o['@id']?.startsWith(base.link)));
          detail = state.details[id] = {
            description: ev?.description || '',
            image: [].concat(ev?.image || [])[0]?.url || [].concat(ev?.image || [])[0] || page.ogImage || null,
          };
        } catch (err) {
          log(`  ! TechSnap ${base.link}: ${err.message}`);
        }
      }
      out.push({
        id,
        source: 'TechSnap',
        ...base,
        image: detail?.image || base.image,
        description: detail?.description || base.description,
        sourceCats: listing === 'hackathons' ? ['hackathons'] : [],
      });
    }
    await sleep(1500);
  }
  return out;
}

// ---------- output ----------
function locationText(e) {
  const place = [e.city, e.state, e.country && e.country !== 'India' ? e.country : ''].filter(Boolean).join(', ');
  if (e.mode === 'online') return 'Online';
  return [place, e.mode === 'hybrid' ? '(online + in person)' : ''].filter(Boolean).join(' ') || 'Not given';
}
const fmt = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '');

function itemFor(e) {
  const when = e.start && e.end && fmt(e.start) !== fmt(e.end) ? `${fmt(e.start)} – ${fmt(e.end)}` : fmt(e.start || e.end);
  const rows = [
    ['📅 When', when],
    ['📍 Where', locationText(e)],
    ['🏷️ Category', e.categories.map((c) => CATEGORY_NAMES[c]).join(', ')],
    ['🏢 Organizer', e.organizer],
    ['⏳ Register by', fmt(e.deadline)],
    ['🏆 Prizes', e.prize],
    ['👥 Team', e.team],
    ['💳 Fee', e.fee],
  ].filter(([, v]) => v);
  const desc = truncate(String(e.description || '').replace(/\s+/g, ' ').trim(), 1200);
  const html =
    (e.image ? `<p><img src="${escapeHtml(e.image)}" alt="" style="max-width:100%;height:auto"></p>` : '') +
    `<ul>${rows.map(([k, v]) => `<li><b>${k}:</b> ${escapeHtml(v)}</li>`).join('')}</ul>` +
    (desc ? `<p>${escapeHtml(desc)}</p>` : '') +
    `<p>Source: ${escapeHtml(e.source)} · <a href="${escapeHtml(e.link)}">View details and register</a></p>`;
  return {
    title: e.title,
    link: e.link,
    guid: e.id,
    date: new Date(e.posted || e.firstSeen),
    author: e.organizer || e.source,
    image: e.image,
    html,
    summary: [when, locationText(e), truncate(desc, 300)].filter(Boolean).join(' · '),
    categories: [...e.categories.map((c) => CATEGORY_NAMES[c]), e.mode === 'online' ? 'Online' : e.city, e.state, e.source],
  };
}

async function writeFeed(rel, title, description, events) {
  const file = path.join(OUT, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const feed = { title, link: `${SITE}/`, description, items: events.slice(0, FEED_MAX).map(itemFor) };
  await fs.writeFile(file, buildRss(feed, `${SITE}/${rel}`));
}

async function listXml(dir) {
  const files = [];
  const walk = async (d) => {
    for (const f of await fs.readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) await walk(p);
      else if (f.name.endsWith('.xml')) files.push(path.relative(OUT, p).replaceAll('\\', '/'));
    }
  };
  await walk(dir);
  return files;
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const state = await fs.readFile(STATE, 'utf8').then(JSON.parse).catch(() => ({ events: [], details: {} }));
  const byId = new Map(state.events.map((e) => [e.id, e]));
  const report = [];
  const now = new Date().toISOString();

  for (const [name, fn] of Object.entries({ unstop, knowafest, techsnap })) {
    if (!SOURCES.includes(name)) continue;
    try {
      const found = await fn(state).catch(async (err) => {
        log(`  ${name} failed (${err.message}); trying again in 15 s`);
        await sleep(15000);
        return fn(state);
      });
      let fresh = 0;
      for (const e of found) {
        if (!e.title || !e.link) continue;
        const old = byId.get(e.id);
        if (!old) fresh++;
        e.firstSeen = old?.firstSeen || now;
        e.description = scrub(e.description);
        e.categories = categorize(e.sourceCats || [], e.title, e.description);
        delete e.sourceCats;
        byId.set(e.id, e);
      }
      report.push(`✅ ${name}: ${found.length} listings read, ${fresh} new`);
    } catch (err) {
      report.push(`⚠️ ${name}: ${err.message} (kept the listings from earlier runs)`);
    }
  }

  // Keep upcoming / still-open events only.
  const cutoff = Date.now() - 24 * 3600e3;
  const alive = (e) => {
    const last = e.end || e.deadline || e.start;
    if (last) return new Date(last).getTime() > cutoff;
    return new Date(e.firstSeen).getTime() > Date.now() - 45 * 24 * 3600e3;
  };
  const events = [...byId.values()].filter(alive).sort((a, b) => new Date(b.posted || b.firstSeen) - new Date(a.posted || a.firstSeen));
  // Same event listed on two sites: keep the first (newest) one.
  const seenTitles = new Set();
  const unique = events.filter((e) => {
    const k = slug(e.title).replace(/-?20\d\d$/, '');
    if (seenTitles.has(k)) return false;
    seenTitles.add(k);
    return true;
  });

  const ids = new Set(events.map((e) => e.id));
  for (const id of Object.keys(state.details)) if (!ids.has(id)) delete state.details[id];

  const publicEvents = unique.map(({ id, source, title, link, image, posted, firstSeen, start, end, deadline, organizer, city, state: st, country, mode, categories, prize, team, fee, description }) => ({
    id, source, title, link, image, posted: posted || firstSeen, start, end, deadline, organizer, city, state: st, country, mode,
    categories, prize, team, fee, description: truncate(String(description || '').replace(/\s+/g, ' ').trim(), 1200),
  }));
  // Nothing changed since the last run: leave the files alone so the repository doesn't grow.
  const hash = crypto.createHash('sha1').update(JSON.stringify(publicEvents)).digest('hex');
  if (hash === state.hash && (await fs.stat(path.join(OUT, 'all.xml')).catch(() => null))) {
    log(['No changes since the last run', ...report].join('\n'));
    return;
  }

  const before = await listXml(OUT);
  const written = new Set();
  const write = async (rel, title, desc, list) => {
    written.add(rel);
    await writeFeed(rel, title, desc, list);
  };
  const groups = (key) => {
    const m = new Map();
    for (const e of unique) for (const k of [].concat(key(e)).filter(Boolean)) m.set(k, [...(m.get(k) || []), e]);
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  };

  await write('all.xml', 'Hackathons & Events in India', 'Upcoming hackathons and student events from Unstop, KnowAFest and TechSnap', unique);
  await write('online.xml', 'Online Hackathons & Events', 'Upcoming online hackathons and events', unique.filter((e) => e.mode === 'online' || e.mode === 'hybrid'));
  const cats = groups((e) => e.categories);
  for (const [c, list] of cats) await write(`category/${c}.xml`, `${CATEGORY_NAMES[c]} — upcoming`, `Upcoming ${CATEGORY_NAMES[c].toLowerCase()} in India and online`, list);
  const states = groups((e) => (e.mode === 'online' ? null : e.state));
  for (const [s, list] of states) await write(`state/${slug(s)}.xml`, `Hackathons & Events in ${s}`, `Upcoming events in ${s}`, list);
  const cities = groups((e) => (e.mode === 'online' ? null : e.city));
  for (const [c, list] of cities) await write(`city/${slug(c)}.xml`, `Hackathons & Events in ${c}`, `Upcoming events in ${c}`, list);
  const hackStates = groups((e) => (e.mode !== 'online' && e.categories.includes('hackathon') ? e.state : null));
  for (const [s, list] of hackStates) await write(`hackathons/${slug(s)}.xml`, `Hackathons in ${s}`, `Upcoming hackathons in ${s}`, list);

  // A feed URL that someone already uses keeps working when it has no events right now.
  for (const rel of before) if (!written.has(rel)) await writeFeed(rel, 'No upcoming events right now', 'This feed fills again when new events are listed', []);

  await fs.writeFile(path.join(OUT, 'events.json'), JSON.stringify({ updated: now, count: publicEvents.length, events: publicEvents }, null, 1));
  for (const d of Object.values(state.details)) if (d.description) d.description = scrub(d.description);
  await fs.writeFile(STATE, JSON.stringify({ hash, events: [...byId.values()].filter(alive), details: state.details }));

  const link = (rel, label, n) => `<li><a href="${rel}">${escapeHtml(label)}</a> <small>(${n})</small> — <code>${escapeHtml(`${SITE}/${rel}`)}</code></li>`;
  await fs.writeFile(
    path.join(OUT, 'index.html'),
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hackathon & event feeds</title>
<style>body{font-family:system-ui;max-width:860px;margin:40px auto;padding:0 16px;line-height:1.5}code{font-size:12px;color:#555;word-break:break-all}h2{margin-top:2em}</style></head><body>
<h1>Hackathon &amp; event feeds</h1><p>${unique.length} upcoming events from Unstop, KnowAFest and TechSnap · updated ${new Date().toUTCString()} · JSON: <a href="events.json">events.json</a></p>
<h2>All</h2><ul>${link('all.xml', 'All events', unique.length)}${link('online.xml', 'Online events', unique.filter((e) => e.mode === 'online' || e.mode === 'hybrid').length)}</ul>
<h2>By category</h2><ul>${cats.map(([c, l]) => link(`category/${c}.xml`, CATEGORY_NAMES[c], l.length)).join('')}</ul>
<h2>Hackathons by state</h2><ul>${hackStates.map(([s, l]) => link(`hackathons/${slug(s)}.xml`, s, l.length)).join('')}</ul>
<h2>All events by state</h2><ul>${states.map(([s, l]) => link(`state/${slug(s)}.xml`, s, l.length)).join('')}</ul>
<h2>By city</h2><ul>${cities.map(([c, l]) => link(`city/${slug(c)}.xml`, c, l.length)).join('')}</ul>
</body></html>\n`,
  );

  const summary = [`Events feed has ${unique.length} upcoming events (${cats.length} categories, ${states.length} states, ${cities.length} cities)`, ...report].join('\n');
  log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, summary.replace(/\n/g, '\n\n') + '\n');
}

await main();
