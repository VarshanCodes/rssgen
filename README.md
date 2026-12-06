# RSS Feed Generator

Turn websites and social media profiles into RSS feeds. Each post in the feed has its **title, content and image**, so your RSS reader shows the full post.

## Start it

Double-click **`start.bat`**, or run:

```
npm install
npm start
```

Then open http://localhost:3000, paste a link, click **Generate** and **Copy** the feed URL into your RSS reader.

You can also build feed URLs by hand:

```
http://localhost:3000/feed?url=https://www.youtube.com/@NASA
http://localhost:3000/feed?url=https://example.com/blog&limit=30&full=1
```

| Option | Meaning |
|---|---|
| `limit=1..50` | Number of posts (default 20) |
| `full=1` | Fetch each article page for the full text (websites) |
| `mode=scrape` | Ignore the site's own feed and read posts from the page |
| `key=...` | Needed only if you set `ACCESS_KEY` |

## What works

| Source | Status | How |
|---|---|---|
| Websites & blogs | ✅ | Uses the site's own feed if it has one (adds missing images). Otherwise reads the posts from the page and pulls the title, image, date and full article text. |
| YouTube | ✅ | Official feed. Channel, @handle, playlist or video links all work. |
| Bluesky | ✅ | Free public API, with images and quoted posts. |
| Mastodon, Substack, Medium, Tumblr, WordPress | ✅ | Their built-in feeds are found automatically. |
| Reddit | ⚠️ | Official feed, but Reddit now often blocks logged-out access. |
| Instagram | ⚠️ | See below. |
| X (Twitter) | ⚠️ | See below. |
| Facebook | ❌ without setup | See below. |

Pages that load their posts only with JavaScript can't be read from the page. Most news sites and blogs are fine.

## Social media setup (optional)

Copy `.env.example` to `.env` and fill in only what you need. Restart after changes.

### Instagram
**Set up on this PC:** [RSSHub](https://github.com/DIYgod/RSSHub) (open source, MIT) is installed in `..\RSSHub`, with a portable Node 26 in `..\RSSHub\.node26`. Its `.env` holds `INSTAGRAM_COOKIE` (your spare account's `sessionid` and `ds_user_id`). This generator's `.env` has `RSSHUB_URL=http://localhost:1200`, so Instagram is read through RSSHub first. `start.bat` starts both.

If your Instagram cookie changes, update **both** `INSTAGRAM_SESSIONID` here and `INSTAGRAM_COOKIE` in `..\RSSHub\.env`. To update RSSHub later: `git pull`, then `pnpm install` and `pnpm build` using the Node in `.node26`.

Without RSSHub, it tries Instagram's public web endpoint. This often fails with **429 (rate limited)**, because Instagram blocks logged-out readers. To make it reliable:
- **Your own account:** make it a Business/Creator account and get an access token from the [Instagram API with Instagram Login](https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login). Set `INSTAGRAM_ACCESS_TOKEN` and `INSTAGRAM_USERNAME`.
- **Other public profiles:** set `INSTAGRAM_SESSIONID` to the `sessionid` cookie from a logged-in instagram.com browser session. **Use a spare account.** Instagram may restrict accounts used this way, and it's against Instagram's terms.
- Or run [RSS-Bridge](https://github.com/RSS-Bridge/rss-bridge) and set `RSSBRIDGE_URL`.

### Facebook
Facebook shows no posts to logged-out visitors.
- **Pages you manage:** create a Page access token in the [Graph API Explorer](https://developers.facebook.com/tools/explorer/) with `pages_read_engagement` and set `FB_PAGE_ACCESS_TOKEN`.
- **Other pages:** run RSS-Bridge and set `RSSBRIDGE_URL` (best effort; often breaks).

### X (Twitter)
Without setup, it uses X's embed timeline. It's often rate-limited and may show older or top posts.
- **Reliable:** a bearer token from [developer.x.com](https://developer.x.com) (reading posts needs a paid tier). Set `X_BEARER_TOKEN`.
- Or point `NITTER_URL` at a Nitter instance you run or trust.

## Hackathon feed on GitHub (free, no PC needed)

**Feed URL:** https://varshancodes.github.io/rssgen/hackathons.xml

Every 3 hours, GitHub Actions ([.github/workflows/hackathon-feed.yml](.github/workflows/hackathon-feed.yml)) starts RSSHub, reads the Instagram accounts in [feeds.config.json](feeds.config.json), keeps the posts that mention a keyword, saves their images into `docs/images` and publishes `docs/` with GitHub Pages. Posts already collected stay in the feed, so a run that Instagram blocks never empties it.

- **Add or remove accounts:** edit [accounts.txt](accounts.txt) on github.com (pencil icon), paste one Instagram link per line, and commit. The feed rebuilds by itself.
- **Change keywords:** edit `keywords` in `feeds.config.json`.
- **Run it now:** Actions tab → "Update hackathon feed" → Run workflow.
- **If GitHub gets blocked by Instagram:** add a repository secret `INSTAGRAM_COOKIE` (`sessionid=...; ds_user_id=...` from a spare account), or run `publish-feed.bat` on your PC while `start.bat` is running. It builds the same feed here and uploads it.
- GitHub pauses scheduled workflows after 60 days without repository activity; open the Actions tab and re-enable it if that happens.

## Hackathon & event feeds from Unstop, KnowAFest and TechSnap

**All feeds:** https://varshancodes.github.io/rssgen/events/ (lists every feed link with counts)

Every 3 hours, [.github/workflows/events-feed.yml](.github/workflows/events-feed.yml) runs [scripts/build-events.js](scripts/build-events.js). It reads upcoming listings from Unstop's public API, KnowAFest's RSS feed and TechSnap's hackathon/event pages, then publishes:

- `events/all.xml` (all), `events/online.xml`
- `events/category/<name>.xml`: hackathon, competition, workshop, coding-contest, conference, webinar, meetup, tech-fest, cultural, training, other
- `events/hackathons/<state>.xml`: hackathons only, e.g. `tamil-nadu.xml`
- `events/state/<state>.xml` and `events/city/<city>.xml`, e.g. `city/chennai.xml`
- `events/events.json`: every event with structured fields (dates, city, state, mode, categories, organizer, prize), for apps

Events drop out after they end. Coordinators' phone numbers and emails are removed; readers find them on the event page. HackathonRadar isn't included: its list loads with JavaScript and its data is offered through a paid API.

## Using it on your phone / RSS reader app

Your reader has to be able to reach this server:
- **Same Wi-Fi:** use the `http://192.168.x.x:3000` address the server prints at startup.
- **Anywhere:** host it online (any Node.js host, a VPS, or Docker: `docker build -t rssgen . && docker run -p 3000:3000 --env-file .env rssgen`). When it's public, set `ACCESS_KEY` so others can't use your server, and set `PUBLIC_URL`.

Cloud servers are blocked by Instagram/X/Reddit more often than home internet.

## How it works

- `server.js`: web page, `/feed` (RSS output), `/api/preview`, and an image proxy for Instagram/Facebook images, which many readers otherwise fail to show.
- `lib/adapters/`: one file per platform. `website.js` handles feed discovery, scraping and article extraction (Mozilla Readability).
- Feeds are cached for `CACHE_MINUTES` (default 15). If a source fails, the last good copy is served.
- Local and private network addresses are refused, so the server can't be used to probe your network.
