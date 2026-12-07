/* MMM-DailyComics node helper
 *
 * Owns fetching and parsing of every configured comic RSS feed, plus the
 * generic archive mode: curated manifests (local JSON files) from which one
 * strip per archive is picked deterministically by local date. The front
 * end never fetches the feeds directly (cross-origin) and never receives raw
 * feed HTML. Socket notifications:
 *   INIT {feeds, archives, refreshAt}
 *
 * Feeds are fetched immediately on INIT (startup/catch-up), then once a
 * day at the local `refreshAt` time (default 06:00, schedule.js) so every
 * tile updates together in a single morning fetch.
 * and receives, per feed (feedIndex = position in the feeds array):
 *   COMIC_DATA  {feedIndex, updatedAt, comic: {title, itemTitle, imageUrl, link, date}}
 *   COMIC_ERROR {feedIndex, message, comic}  comic = last good comic, or null
 */

const fs = require('node:fs');
const path = require('node:path');
const NodeHelper = require('node_helper');
const { parseFeed } = require('./parseFeed');
const { parseServedManifest, pickByLocalDate } = require('./parseArchive');
const { DEFAULT_REFRESH_AT, parseRefreshAt, normalizeRefreshAt, nextRefreshAt, isPublishedToday } = require('./schedule');

const FETCH_TIMEOUT_MS = 30 * 1000;
const FETCH_RETRY_DELAY_MS = 5 * 1000;
const USER_AGENT = 'MMM-DailyComics/1.0 (+https://github.com/acamann/MMM-DailyComics)';

module.exports = NodeHelper.create({
	start() {
		console.log(`Starting node helper: ${this.name}`);
		this.updateTimer = null;
		this._updating = false;
		this.config = null;
		// Last successful comic per feed URL, kept across failed refreshes.
		this.lastGood = new Map();
		// Last successful pick per archive tile index.
		this.lastGoodArchive = new Map();
	},

	stop() {
		if (this.updateTimer) {
			clearTimeout(this.updateTimer);
			this.updateTimer = null;
		}
	},

	socketNotificationReceived(notification, payload) {
		if (notification === 'INIT') {
			this.config = payload || {};
			this._update();
		}
	},

	_feeds() {
		const feeds = this.config && this.config.feeds;
		return Array.isArray(feeds) ? feeds : [];
	},

	_archives() {
		const archives = this.config && this.config.archives;
		return Array.isArray(archives) ? archives : [];
	},

	// Archive manifest paths are resolved against the MagicMirror root
	// (cwd when the server starts, e.g. "config/xkcd-kid-friendly.json"),
	// falling back to the module's parent directory; absolute paths win.
	_resolveManifestPath(manifestPath) {
		if (path.isAbsolute(manifestPath)) return manifestPath;
		const candidates = [
			path.resolve(process.cwd(), manifestPath),
			path.resolve(__dirname, '..', '..', manifestPath)
		];
		return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0];
	},

	_scheduleNext() {
		if (this.updateTimer) {
			clearTimeout(this.updateTimer);
		}
		// Once a day at the configured local time (`refreshAt`), not on a
		// rolling interval from process start: an interval anchored to
		// startup fires at arbitrary times of day, so a refresh landing
		// between two feeds' publish times shows a mixed-age page (new
		// strips for some feeds, yesterday's for others) and flips tiles
		// again mid-day. Invalid values fall back to the default.
		const configured = this.config && this.config.refreshAt;
		if (configured !== undefined && configured !== null && !parseRefreshAt(configured)) {
			console.warn(`MMM-DailyComics: invalid refreshAt "${configured}", falling back to ${DEFAULT_REFRESH_AT}`);
		}
		const refreshAt = normalizeRefreshAt(configured);
		const next = nextRefreshAt(refreshAt);
		this.updateTimer = setTimeout(() => this._update(), next.getTime() - Date.now());
		console.log(`MMM-DailyComics: next refresh at ${next.toLocaleString()} (daily at ${refreshAt})`);
	},

	async _update() {
		// A client reload can send INIT again while a fetch round is still in
		// flight. Skip the duplicate instead of piling on requests (which
		// starved the network on the Pi and made every feed time out).
		if (this._updating) {
			return;
		}
		this._updating = true;

		const feeds = this._feeds();
		const archives = this._archives();

		// Every feed/archive is independent: one bad URL, HTTP error or
		// malformed XML must not block or blank the others. allSettled also
		// guarantees the next refresh is scheduled even if a send fails
		// unexpectedly. Archive tiles follow the RSS tiles in config order,
		// so their feedIndex values are offset by the feed count.
		const jobs = feeds.map((feed, index) => this._updateFeed(feed, index));
		archives.forEach((archive, i) => jobs.push(this._updateArchive(archive, feeds.length + i)));
		await Promise.allSettled(jobs);

		this._updating = false;
		this._scheduleNext();
	},

	async _fetchFeed(url) {
		const request = async () => {
			const response = await fetch(url, {
				headers: {
					'User-Agent': USER_AGENT,
					Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*'
				},
				redirect: 'follow',
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
			});

			if (!response.ok) {
				throw new Error(`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`);
			}

			return response.text();
		};

		// These feeds are large and the Pi is on Wi-Fi, so one transient
		// timeout should not immediately mark every strip stale.
		try {
			return await request();
		} catch (err) {
			await new Promise(resolve => setTimeout(resolve, FETCH_RETRY_DELAY_MS));
			try {
				return await request();
			} catch {
				throw err;
			}
		}
	},

	async _updateFeed(feed, index) {
		const url = feed && typeof feed.url === 'string' ? feed.url.trim() : '';
		const label = (feed && typeof feed.title === 'string' && feed.title.trim()) || `feed ${index + 1}`;

		// A missing feed URL is a configuration error, not a crash: report it
		// for this tile only and keep retrying in case config.js is edited
		// (it is watched).
		if (!url || url.includes('${')) {
			const message = `No comic feed URL configured for "${label}". Set feeds[${index}].url in config.js (a COMIC_* value in config/config.env).`;
			console.error(`MMM-DailyComics: ${message}`);
			this.sendSocketNotification('COMIC_ERROR', {
				feedIndex: index,
				message,
				comic: this.lastGood.get(url) || null
			});
			return;
		}

		try {
			const xml = await this._fetchFeed(url);
			const parsed = parseFeed(xml, url);

			const comic = {
				title: (feed.title && String(feed.title).trim()) || parsed.feedTitle || parsed.itemTitle || 'Daily Comic',
				// The item's own title is the text fallback when there is no image.
				itemTitle: parsed.itemTitle,
				imageUrl: parsed.imageUrl,
				link: parsed.link,
				date: parsed.date,
				// Whether this strip is today's, for per-feed
				// `showOnlyToday` (front end shows a placeholder instead
				// of an older strip on days the feed didn't publish).
				publishedToday: isPublishedToday(parsed.date),
				// Caption printed underneath the strip (JSON Feed
				// content_html text, e.g. The Far Side); null for XML feeds.
				caption: parsed.caption || null
			};

			this.lastGood.set(url, comic);
			this.sendSocketNotification('COMIC_DATA', {
				feedIndex: index,
				updatedAt: new Date().toISOString(),
				comic
			});
		} catch (err) {
			const message = `MMM-DailyComics: could not load "${label}" — ${err && err.message ? err.message : err}`;
			console.error(message);
			// Keep this feed's last good strip on screen (marked stale) instead
			// of blanking its tile on a transient failure. Recompute
			// publishedToday against today: a Sunday strip kept through a
			// failed Monday refresh is no longer "today".
			const lastGood = this.lastGood.get(url) || null;
			this.sendSocketNotification('COMIC_ERROR', {
				feedIndex: index,
				message,
				comic: lastGood ? {...lastGood, publishedToday: isPublishedToday(lastGood.date)} : null
			});
		}
	},

	// Archive mode: read a curated served manifest (local JSON) and pick
	// today's strip deterministically by local date. The file is re-read on
	// every refresh, so dropping in a refreshed pool (newly curated strips)
	// extends the rotation without touching config or restarting. Any
	// failure (missing file, bad JSON, no valid comics) surfaces on this
	// tile only, keeping the last good pick visible.
	_updateArchive(archive, index) {
		const label = (archive && typeof archive.title === 'string' && archive.title.trim()) || `archive ${index + 1}`;
		const manifestPath = archive && typeof archive.manifest === 'string' ? archive.manifest.trim() : '';

		if (!manifestPath || manifestPath.includes('${')) {
			const message = `No archive manifest configured for "${label}". Set archives[].manifest in config.js to a served manifest JSON file.`;
			console.error(`MMM-DailyComics: ${message}`);
			this.sendSocketNotification('COMIC_ERROR', {
				feedIndex: index,
				message,
				comic: this.lastGoodArchive.get(index) || null
			});
			return;
		}

		try {
			const resolved = this._resolveManifestPath(manifestPath);
			const parsed = parseServedManifest(JSON.parse(fs.readFileSync(resolved, 'utf8')));
			const { comic: picked } = pickByLocalDate(parsed.comics, new Date());
			const comic = {
				title: (archive.title && String(archive.title).trim()) || 'Daily Comic',
				// The strip's own title, shown under the archive nameplate.
				itemTitle: picked.title,
				imageUrl: picked.imageUrl,
				link: picked.sourceUrl,
				// Date-only strings are anchored at local noon so the front
				// end's locale formatting cannot shift them by a day.
				date: picked.date && /^\d{4}-\d{2}-\d{2}$/.test(picked.date) ? `${picked.date}T12:00:00` : picked.date || null,
				// Archive picks are always "today's" serving, never stale placeholders.
				publishedToday: true,
				showItemTitle: true,
				attribution: parsed.attribution,
				caption: null
			};
			this.lastGoodArchive.set(index, comic);
			this.sendSocketNotification('COMIC_DATA', {
				feedIndex: index,
				updatedAt: new Date().toISOString(),
				comic
			});
		} catch (err) {
			const message = `MMM-DailyComics: could not load archive "${label}" — ${err && err.message ? err.message : err}`;
			console.error(message);
			this.sendSocketNotification('COMIC_ERROR', {
				feedIndex: index,
				message,
				comic: this.lastGoodArchive.get(index) || null
			});
		}
	}
});
