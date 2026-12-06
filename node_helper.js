/* MMM-DailyComics node helper
 *
 * Owns fetching and parsing of every configured comic RSS feed. The front
 * end never fetches the feeds directly (cross-origin) and never receives raw
 * feed HTML. Socket notifications:
 *   INIT {feeds, updateInterval}
 * and receives, per feed (feedIndex = position in the feeds array):
 *   COMIC_DATA  {feedIndex, updatedAt, comic: {title, itemTitle, imageUrl, link, date}}
 *   COMIC_ERROR {feedIndex, message, comic}  comic = last good comic, or null
 */

const NodeHelper = require('node_helper');
const { parseFeed } = require('./parseFeed');

const FETCH_TIMEOUT_MS = 15 * 1000;
const DEFAULT_UPDATE_INTERVAL = 12 * 60 * 60 * 1000;
const USER_AGENT = 'MMM-DailyComics/1.0 (+https://github.com/acamann/MMM-DailyComics)';

module.exports = NodeHelper.create({
	start() {
		console.log(`Starting node helper: ${this.name}`);
		this.updateTimer = null;
		this.config = null;
		// Last successful comic per feed URL, kept across failed refreshes.
		this.lastGood = new Map();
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

	_scheduleNext() {
		if (this.updateTimer) {
			clearTimeout(this.updateTimer);
		}
		const configured = Number(this.config && this.config.updateInterval);
		const delay = configured > 0 ? configured : DEFAULT_UPDATE_INTERVAL;
		this.updateTimer = setTimeout(() => this._update(), delay);
	},

	async _update() {
		const feeds = this._feeds();

		// Every feed is independent: one bad URL, HTTP error or malformed XML
		// must not block or blank the others. allSettled also guarantees the
		// next refresh is scheduled even if a send fails unexpectedly.
		await Promise.allSettled(feeds.map((feed, index) => this._updateFeed(feed, index)));

		this._scheduleNext();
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

			const xml = await response.text();
			const parsed = parseFeed(xml, url);

			const comic = {
				title: (feed.title && String(feed.title).trim()) || parsed.feedTitle || parsed.itemTitle || 'Daily Comic',
				// The item's own title is the text fallback when there is no image.
				itemTitle: parsed.itemTitle,
				imageUrl: parsed.imageUrl,
				link: parsed.link,
				date: parsed.date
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
			// of blanking its tile on a transient failure.
			this.sendSocketNotification('COMIC_ERROR', {
				feedIndex: index,
				message,
				comic: this.lastGood.get(url) || null
			});
		}
	}
});
