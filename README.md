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
    updateInterval: 12 * 60 * 60 * 1000, // every 12 hours
    feeds: [
      { title: "Peanuts", url: "${COMIC_DAILY_STRIP}" },
      { title: "Calvin & Hobbes", url: "${COMIC_CALVIN_AND_HOBBES}" }
      // ...any number of feeds
    ]
  }
}
```

Put the feed URLs in `config/config.env` (never hardcode them in `config.js`):

```dotenv
# RSS feeds for MMM-DailyComics
COMIC_DAILY_STRIP=https://comiccaster.xyz/rss/peanuts
COMIC_CALVIN_AND_HOBBES=https://comiccaster.xyz/rss/calvinandhobbes
```

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `feeds` | `[]` | **Any number** of `{ title?, url, showTitle? }` entries, each rendered as its own tile in config order. `title` overrides the feed's own title; `showTitle: false` hides that tile's nameplate (e.g. when the strip already prints its own name). |
| `columns` | `2` | Number of strip columns. Must be a positive integer; `0`, negative or non-numeric values fall back to `2`, fractions are floored to at least `1`. |
| `updateInterval` | `12 * 60 * 60 * 1000` | Milliseconds between refreshes. |
| `header` | `""` | Page header, rendered fixed above the scrolling strips (e.g. `"The Funny Papers"`). Empty hides it. |
| `showTitle` | `true` | Show each strip's name above it (per-feed `feeds[].showTitle` overrides this). |
| `showDate` | `false` | Show the strip's publish date under its name. |
| `animationSpeed` | `0` | MagicMirror's fade-in speed; `0` is instant. |

## How it works

- `node_helper.js` fetches **every** configured feed (Node's global `fetch`,
  15 s timeout, redirects allowed, descriptive `User-Agent`) and parses each
  with `fast-xml-parser`. Feeds are fetched independently: one bad URL, HTTP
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
- An image that fails to load in the browser shows "Comic unavailable" in that
  tile only, rather than a broken-image icon.
- The strip grid scrolls vertically (native swipe on touch). Floating up/down
  arrow buttons scroll by about one viewport and only appear when there is
  somewhere to scroll. Scroll position survives re-renders.
- Refreshes use a self-rescheduling `setTimeout`, cleared on `stop()`.

Socket messages: `INIT` → per feed `COMIC_DATA` / `COMIC_ERROR`, each carrying
the feed's `feedIndex`.

## Tests

```bash
npm test
```

Runs the `node:test` parser suite against RSS 2.0, Atom, CDATA, relative-URL,
media, no-image and malformed-XML fixtures.

## Layout

A fixed header, then a bounded scroll area holding a CSS grid of tiles
(`columns` wide, default 2). Each tile is a nameplate (name + optional date,
left-aligned) above its strip. Strips render at column width with natural
aspect ratio, so tall Sunday strips and short weekday strips are both
uncropped and rows are not forced to a uniform height. Only the grid scrolls;
the header and the right nav dock stay put.

## License

MIT
