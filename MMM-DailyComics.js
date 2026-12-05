/* MMM-DailyComics
 * MagicMirror² module — shows the latest daily comic strip from an RSS feed.
 *
 * v1 renders one feed as a single full-panel tile. The DOM is tile-shaped
 * so a future version can show up to four feeds in a 2×2 grid.
 *
 * The front end never fetches the feed itself: node_helper.js fetches and
 * parses it, then sends plain records over the MagicMirror socket.
 */

// eslint-disable-next-line no-undef
Module.register('MMM-DailyComics', {
	defaults: {
		feeds: [], // [{title?, url}] — v1 uses only the first entry
		updateInterval: 12 * 60 * 60 * 1000, // every 12 hours
		header: '', // MagicMirror module header; '' hides it
		showTitle: true, // title bar inside the tile
		showDate: false, // strip publish date under the title
		animationSpeed: 0
	},

	start() {
		this.comic = null;
		this.error = null;
		this.stale = false;
		this.imageFailed = false;

		const feeds = Array.isArray(this.config.feeds) ? this.config.feeds : [];
		if (feeds.length > 1) {
			// eslint-disable-next-line no-console
			console.warn(`[MMM-DailyComics] v1 displays a single feed; ignoring ${feeds.length - 1} extra feed(s).`);
		}

		this.sendSocketNotification('INIT', {
			feeds,
			updateInterval: this.config.updateInterval
		});
	},

	getStyles() {
		return ['MMM-DailyComics.css'];
	},

	getDom() {
		const wrapper = document.createElement('div');
		wrapper.className = 'daily-comics';

		const grid = document.createElement('div');
		grid.className = 'comic-grid';

		const tile = document.createElement('div');
		tile.className = 'comic-tile';
		if (this.stale) {
			tile.classList.add('is-stale');
		}

		const titlebar = this._buildTitlebar();
		if (titlebar) {
			tile.append(titlebar);
		}
		tile.append(this._buildBody());

		grid.append(tile);
		wrapper.append(grid);
		return wrapper;
	},

	socketNotificationReceived(notification, payload) {
		if (notification === 'COMIC_DATA') {
			this.comic = payload.comic || null;
			this.error = null;
			this.stale = false;
			this.imageFailed = false;
			this.updateDom(this.config.animationSpeed);
		} else if (notification === 'COMIC_ERROR') {
			const message = typeof payload === 'string' ? payload : payload && payload.message;
			// The helper may include the last good comic from its cache.
			if (payload && typeof payload === 'object' && payload.comic) {
				this.comic = payload.comic;
			}
			this.error = message || 'Could not load the comic feed.';
			this.stale = !!this.comic;
			this.imageFailed = false;
			this.updateDom(this.config.animationSpeed);
		}
	},

	_buildTitlebar() {
		const bar = document.createElement('div');
		bar.className = 'comic-titlebar';

		const text = document.createElement('div');
		text.className = 'comic-title-text';

		if (this.config.showTitle && this.comic) {
			const title = document.createElement('div');
			title.className = 'comic-title';
			title.textContent = this.comic.title || 'Daily Comic';
			text.append(title);

			if (this.config.showDate && this.comic.date) {
				const when = new Date(this.comic.date);
				if (!Number.isNaN(when.getTime())) {
					const date = document.createElement('div');
					date.className = 'comic-date';
					date.textContent = when.toLocaleDateString(undefined, {
						year: 'numeric', month: 'short', day: 'numeric'
					});
					text.append(date);
				}
			}
		}

		if (text.childNodes.length) {
			bar.append(text);
		}

		if (this.stale) {
			const stale = document.createElement('div');
			stale.className = 'comic-stale';
			stale.textContent = 'stale';
			bar.append(stale);
		}

		return bar.childNodes.length ? bar : null;
	},

	_buildBody() {
		const body = document.createElement('div');
		body.className = 'comic-body';

		if (this.comic) {
			const imageUrl = this.imageFailed ? null : this._safeImageUrl(this.comic.imageUrl);

			if (imageUrl) {
				body.append(this._buildImage(imageUrl));
			} else {
				// No extractable image (F7) or a failed image load (F8):
				// plain text, never a broken-image icon.
				const fallback = document.createElement('div');
				fallback.className = 'comic-fallback';
				fallback.textContent = this.imageFailed
					? 'Comic unavailable'
					: (this.comic.itemTitle || this.comic.title || 'No comic image available');
				body.append(fallback);
			}
		} else if (this.error) {
			const error = document.createElement('div');
			error.className = 'comic-error';
			error.textContent = this.error;
			body.append(error);
		} else {
			const loading = document.createElement('div');
			loading.className = 'comic-status';
			loading.textContent = 'Loading …';
			body.append(loading);
		}

		return body;
	},

	_buildImage(url) {
		const img = document.createElement('img');
		img.className = 'comic-image';
		img.src = url;
		img.alt = this.comic.itemTitle || this.comic.title || 'Daily comic';
		img.referrerPolicy = 'no-referrer';
		img.addEventListener('error', () => {
			if (this.imageFailed) {
				return;
			}
			this.imageFailed = true;
			this.updateDom(this.config.animationSpeed);
		});
		return img;
	},

	// Only http(s) image URLs ever reach an img.src.
	// eslint-disable-next-line class-methods-use-this
	_safeImageUrl(raw) {
		if (!raw) {
			return null;
		}
		try {
			const url = new URL(raw);
			return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
		} catch {
			return null;
		}
	}
});
