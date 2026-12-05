# MMM-DailyComics

A [MagicMirror²](https://magicmirror.builders/) module that displays the
**latest daily comic strip from an RSS feed** as a full-panel tile, with the
comic's title. v1 shows one feed; the layout is tile-shaped so a future version
can show up to four feeds in a 2×2 grid.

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
    updateInterval: 12 * 60 * 60 * 1000, // every 12 hours
    feeds: [
      { title: "Peanuts", url: "${COMIC_DAILY_STRIP}" }
    ]
  }
}
```

Put the feed URL in `config/config.env` (never hardcode it in `config.js`):

```dotenv
# RSS feed for MMM-DailyComics
COMIC_DAILY_STRIP=https://comiccaster.xyz/rss/peanuts
```

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `feeds` | `[]` | Array of `{ title?, url }`. **v1 uses exactly the first entry**; extra entries are ignored with a console warning. `title` overrides the feed's own title. |
| `updateInterval` | `12 * 60 * 60 * 1000` | Milliseconds between refreshes. |
| `header` | `""` | MagicMirror's built-in module header (e.g. `"Comics"`). Empty hides it. |
| `showTitle` | `true` | Show the comic title bar inside the tile. |
| `showDate` | `false` | Show the strip's publish date under the title. |
| `animationSpeed` | `0` | MagicMirror's fade-in speed; `0` is instant. |

## How it works

- `node_helper.js` fetches the feed (Node's global `fetch`, 15 s timeout,
  redirects allowed, descriptive `User-Agent`) and parses it with
  `fast-xml-parser`. The front end never fetches the feed (cross-origin) and
  never receives raw feed HTML.
- RSS 2.0 and Atom are supported. The newest item by `pubDate` / `updated` /
  `dc:date` wins, **preferring the newest item that actually has a strip
  image** so a text notice ("feed retiring", copyright notice) cannot hide the
  last real comic. If no item has an image, the newest item's title is shown as
  text.
- Image extraction order: `<enclosure type="image/*">` → `media:content` →
  `media:thumbnail` → first `<img src>` in `content:encoded` / `description` /
  Atom `content`. Relative URLs resolve against the feed URL; only `http:` /
  `https:` is accepted.
- On a failed refresh the last good strip stays on screen with a subtle
  `stale` label. A feed that has never loaded shows the error instead.
- An image that fails to load in the browser shows "Comic unavailable"
  rather than a broken-image icon.
- Refreshes use a self-rescheduling `setTimeout`, cleared on `stop()`.

Socket messages: `INIT` → `COMIC_DATA` / `COMIC_ERROR`.

## Tests

```bash
npm test
```

Runs the `node:test` parser suite against RSS 2.0, Atom, CDATA, relative-URL,
media, no-image and malformed-XML fixtures.

## Layout

One tile filling the workspace: title bar (title + optional date), then the
image area (`max-width/max-height: 100%; object-fit: contain`) so wide daily
strips and taller Sunday strips both fit without scrolling.

## License

MIT
