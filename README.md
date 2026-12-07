# MMM-DailyComics

A [MagicMirror²](https://magicmirror.builders/) module that displays the
**latest daily comic strip from any number of RSS feeds** as "The Funny
Papers" — a newspaper-style page of strips, each with its own nameplate, laid
out in a scrollable multi-column grid.

## Installation

```bash
cd ~/MagicMirror/modules
git clone https://github.com/acamann/MMM-DailyComics.git MMM-DailyComics
cd MMM-DailyComics
npm install
```

## Configuration

Add to `config/config.js`:

```js
{
  module: "MMM-DailyComics",
  position: "fullscreen_below",
  config: {
    animationSpeed: 0,
    header: "The Funny Papers",
    columns: 2, // NEW: strip columns (default 2)
    refreshAt: "06:00", // fetch every feed together once daily at 06:00 local time
    feeds: [
      { title: "Peanuts", url: "${COMIC_PEANUTS}" },
      { title: "Garfield", url: "${COMIC_GARFIELD}" },
      { title: "The Far Side", url: "${COMIC_FAR_SIDE}" }
      // ...any number of feeds
    ],
    archives: [
      { title: "xkcd", manifest: "config/xkcd-kid-friendly.json" }
      // ...any number of curated archives (see Archive mode below)
    ]
  }
}
```

Put the feed URLs in `config/config.env` (never hardcode them in `config.js`):

```dotenv
# RSS feeds for MMM-DailyComics
COMIC_PEANUTS=https://comiccaster.xyz/rss/peanuts
COMIC_GARFIELD=https://comiccaster.xyz/rss/garfield
COMIC_FAR_SIDE=https://dyn.tedder.me/rss/farside/daily.json
```

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `feeds` | `[]` | **Any number** of `{ title?, url, showTitle?, showOnlyToday?, halfWidth? }` entries, each rendered as its own tile in config order. `title` overrides the feed's own title; `showTitle: false` hides that tile's nameplate (e.g. when the strip already prints its own name); `showOnlyToday: true` shows the strip only on the calendar date it was published (placeholder on other days) — for feeds that don't publish daily, e.g. a Sundays-only strip; `halfWidth: true` renders the tile at half a normal tile's width (for taller/portrait strips; consecutive half-width tiles pair up in a row). |
| `archives` | `[]` | **Any number** of `{ title?, manifest, showTitle? }` entries, each rendered as its own tile after the RSS feeds. `manifest` is a served-manifest JSON file (path relative to the MagicMirror root, e.g. `"config/xkcd-kid-friendly.json"`, or absolute) holding a curated comic pool; one strip per archive rotates daily by local date (see Archive mode). |
| `columns` | `2` | Number of strip columns. Must be a positive integer; `0`, negative or non-numeric values fall back to `2`, fractions are floored to at least `1`. |
| `refreshAt` | `"06:00"` | Local time of day (`"HH:MM"`, 24-hour, on the machine running `node_helper.js`) at which every feed is fetched together, once daily. Strips load immediately on startup, then the next fetch is scheduled for the next `refreshAt`. Invalid values fall back to `"06:00"`. (Replaces the old `updateInterval` milliseconds option — remove it from existing configs.) |
| `header` | `""` | Page header, rendered fixed above the scrolling strips (e.g. `"The Funny Papers"`). Empty hides it. |
| `showTitle` | `true` | Show each strip's name above it (per-feed `feeds[].showTitle` overrides this). |
| `showDate` | `false` | Show the strip's publish date under its name. |
| `animationSpeed` | `0` | MagicMirror's fade-in speed; `0` is instant. |

## Archive mode

An archive entry points at a **served manifest** JSON file: a curated pool of
comics (`{version, attribution: {creator, license, ...}, comics: [{num,
title, date, imageUrl, sourceUrl, alt}]}` — see `parseArchive.js`). The
helper re-reads the file on every refresh and picks
`comics[localDayNumber % comics.length]`, so the tile rotates deterministically
once per calendar day and a refreshed manifest (e.g. an extended curated pool
dropped in by automation) takes effect at the next refresh with no config
change. Archive tiles show the strip's own title under the archive nameplate
plus the manifest's attribution line (creator · license). Images stay remote.
A missing/invalid manifest surfaces as that tile's error state only; the last
good pick stays visible (stale) across failed refreshes.

## How it works

- `node_helper.js` fetches **every** configured feed (Node's global `fetch`,
  15 s timeout, redirects allowed, descriptive `User-Agent`) and parses each
  one (`fast-xml-parser` for RSS/Atom; JSON Feed v1 natively). Feeds are fetched independently: one bad URL, HTTP
  error or malformed XML never blocks or blanks the others. The front end never
  fetches a feed (cross-origin) and never receives raw feed HTML.
- RSS 2.0 and Atom are supported. The newest item by `pubDate` / `updated` /
  `dc:date` wins, **preferring the newest item that actually has a strip
  image** so a text notice ("feed retiring", copyright notice) cannot hide the
  last real comic. If no item has an image, the newest item's title is shown as
  text.
- Image extraction order: `<enclosure type="image/*">` → `media:content` →
  `media:thumbnail` → first `<img src>` in `content:encoded` / `description` /
  Atom `content`. Relative URLs resolve against the feed URL; only `http:` /
  `https:` is accepted.
- On a failed refresh that feed's last good strip stays on screen with a
  subtle `stale` label. A feed that has never loaded shows its own error in its
  own tile.
- JSON Feed items take their strip image from the item's `image` field or the
  first `<img>` in `content_html`; the rest of the full `content_html` text
  (e.g. The Far Side's caption printed underneath the strip) is rendered as
  plain text below the image.
- An image that fails to load in the browser shows "Comic unavailable" in that
  tile only, rather than a broken-image icon.
- The strip grid scrolls vertically (native swipe on touch). Floating up/down
  arrow buttons scroll by about one viewport and only appear when there is
  somewhere to scroll. Scroll position survives re-renders.
- Refreshes use a self-rescheduling `setTimeout` to the next local `refreshAt` (cleared on `stop()`), with an immediate fetch on startup. Because every feed is fetched in the same daily round, the page updates coherently once a day instead of flipping tiles at arbitrary times. A feed that publishes less often than daily (e.g. weekly, or Mon/Wed/Fri) or later in the day than `refreshAt` simply keeps showing its latest strip until the next daily fetch — that is the publisher's cadence, not a scheduling miss. With `showOnlyToday: true` on a feed, off-days show a "No new … today" placeholder instead of the previous strip.

Socket messages: `INIT` → per feed `COMIC_DATA` / `COMIC_ERROR`, each carrying
the feed's `feedIndex`.

## Tests

```bash
npm test
```

Runs the `node:test` parser suite against RSS 2.0, Atom, CDATA, relative-URL,
media, no-image, malformed-XML and JSON Feed (`content_html` caption)
fixtures, plus scheduling tests for `refreshAt` / `showOnlyToday` dates.

## Layout

A fixed header, then a bounded scroll area holding a CSS grid of tiles
(`columns` wide, default 2). Each tile is a nameplate (name + optional date,
left-aligned) above its strip. Strips render at column width with natural
aspect ratio, so tall Sunday strips and short weekday strips are both
uncropped and rows are not forced to a uniform height. Only the grid scrolls;
the header and the right nav dock stay put.

## License

MIT
