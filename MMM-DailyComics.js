/* MMM-DailyComics
 * MagicMirror² module — the "Funny Papers": a newspaper-style comics page
 * showing the latest strip from any number of RSS feeds.
 *
 * Feeds are laid out in a scrollable CSS grid (config `columns`, default 2).
 * Each feed has its own state, so a broken feed only affects its own tile.
 *
 * The front end never fetches a feed itself: node_helper.js fetches and
 * parses them, then sends plain records over the MagicMirror socket.
 */

// eslint-disable-next-line no-undef
Module.register('MMM-DailyComics', {
	defaults: {
		feeds: [], // [{title?, url}] — any number of RSS/Atom feeds
		archives: [], // [{title?, manifest}] — curated pools, one strip/day each (see parseArchive.js)
		columns: 2, // strip columns; invalid values fall back to 2
		refreshAt: '06:00', // fetch every feed together once daily at this local time
		header: '', // page header rendered inside the bounded panel
		showTitle: true, // per-strip name above each strip
		showDate: false, // strip publish date under the name
		animationSpeed: 0
	},

	// In fullscreen_below the core forces .module-content to 100% height, so a
	// core-rendered header would push the panel past the screen and clip the
	// scroll area. We render the header ourselves inside the bounded layout.
	getHeader() {
		return '';
	},

	start() {
		this.feedStates = [];
		this._savedScrollTop = 0;
		this._pendingScrollTop = 0;
		this._restoreScheduled = false;
		this._drag = null;

		this.feeds = Array.isArray(this.config.feeds) ? this.config.feeds : [];
		this.archives = Array.isArray(this.config.archives) ? this.config.archives : [];
		// Tiles are feeds first, then archives (feedIndex space is shared).
		this.sources = [...this.feeds, ...this.archives];
		this.feedStates = this.sources.map(() => this._newFeedState());

		// Image loads change tile heights, which changes whether the arrows
		// should be visible.
		this._resizeHandler = () => this._updateArrows();
		window.addEventListener('resize', this._resizeHandler);

		this.sendSocketNotification('INIT', {
			feeds: this.feeds,
			archives: this.archives,
			refreshAt: this.config.refreshAt
		});
	},

	suspend() {
		if (this._resizeHandler) {
			window.removeEventListener('resize', this._resizeHandler);
			this._resizeHandler = null;
		}
	},

	resume() {
		if (!this._resizeHandler) {
			this._resizeHandler = () => this._updateArrows();
			window.addEventListener('resize', this._resizeHandler);
		}
		this._updateArrows();
	},

	getStyles() {
		return ['MMM-DailyComics.css'];
	},

	getDom() {
		// Preserve the strip area's scroll position across rebuilds (refresh
		// timer, a feed arriving after another). Skip while a restore is still
		// pending so a second rebuild cannot read the not-yet-restored 0.
		const existingScroll = this._scrollElement();
		if (existingScroll && !this._restoreScheduled) {
			this._savedScrollTop = existingScroll.scrollTop;
		}
		this._pendingScrollTop = this._savedScrollTop;

		const wrapper = document.createElement('div');
		wrapper.className = 'daily-comics';

		if (this.config.header) {
			const header = document.createElement('div');
			header.className = 'comics-header';
			header.textContent = this.config.header;
			wrapper.append(header);
		}

		if (!this.sources.length) {
			const empty = document.createElement('div');
			empty.className = 'comic-status';
			empty.textContent = 'No comic feeds configured.';
			wrapper.append(empty);
			return wrapper;
		}

		const viewport = document.createElement('div');
		viewport.className = 'comics-viewport';

		const scroller = document.createElement('div');
		scroller.className = 'comics-scroll';
		scroller.addEventListener('scroll', () => this._updateArrows());
		// Drag-to-scroll fallback (see _onPointerMove): the Pi touchscreen can
		// arrive as a plain pointer, where a swipe is a mouse drag and the
		// browser never scrolls the container natively.
		scroller.addEventListener('pointerdown', event => this._onPointerDown(event));
		scroller.addEventListener('pointermove', event => this._onPointerMove(event));
		scroller.addEventListener('pointerup', event => this._endPointerDrag(event));
		scroller.addEventListener('pointercancel', () => { this._drag = null; });
		scroller.addEventListener('pointerleave', event => this._endPointerDrag(event));
		// Real user input cancels a pending scroll restore so it can never
		// fight someone who starts scrolling during a rebuild.
		['touchstart', 'wheel', 'pointerdown'].forEach((eventName) => {
			scroller.addEventListener(eventName, () => {
				this._pendingScrollTop = 0;
			}, {passive: true});
		});

		const grid = document.createElement('div');
		grid.className = 'comic-grid';
		grid.style.setProperty('--comic-columns', String(this._columnCount()));

		this.sources.forEach((feed, index) => {
			grid.append(this._buildTile(feed, index));
		});

		scroller.append(grid);
		viewport.append(scroller);
		viewport.append(this._buildArrowButton('up'));
		viewport.append(this._buildArrowButton('down'));
		wrapper.append(viewport);

		this._scheduleScrollRestore();
		return wrapper;
	},

	socketNotificationReceived(notification, payload) {
		if (notification !== 'COMIC_DATA' && notification !== 'COMIC_ERROR') {
			return;
		}

		const data = payload && typeof payload === 'object' ? payload : {};
		const index = Number.isInteger(data.feedIndex) ? data.feedIndex : 0;
		this._ensureFeedState(index);
		const state = this.feedStates[index];

		if (notification === 'COMIC_DATA') {
			state.comic = data.comic || null;
			state.error = null;
			state.stale = false;
			state.imageFailed = false;
		} else {
			const message = typeof payload === 'string' ? payload : data.message;
			// The helper may include this feed's last good comic from its cache.
			if (data.comic) {
				state.comic = data.comic;
			}
			state.error = message || 'Could not load the comic feed.';
			state.stale = !!state.comic;
			state.imageFailed = false;
		}

		this.updateDom(this.config.animationSpeed);
	},

	// ---------------------------------------------------------------
	// Layout helpers
	// ---------------------------------------------------------------

	_newFeedState() {
		return {comic: null, error: null, stale: false, imageFailed: false};
	},

	_ensureFeedState(index) {
		while (this.feedStates.length <= index) {
			this.feedStates.push(this._newFeedState());
		}
	},

	// columns must be a positive integer. Non-numeric / 0 / negative values
	// fall back to 2; fractions are floored to at least 1.
	_columnCount() {
		const value = Number(this.config.columns);
		if (!Number.isFinite(value) || value <= 0) {
			return 2;
		}
		return Math.max(1, Math.floor(value));
	},

	_scrollElement() {
		// eslint-disable-next-line no-undef
		const root = document.getElementById(this.identifier);
		return root ? root.querySelector('.comics-scroll') : null;
	},

	_arrowButton(direction) {
		// eslint-disable-next-line no-undef
		const root = document.getElementById(this.identifier);
		return root ? root.querySelector(`.comics-arrow-${direction}`) : null;
	},

	_scheduleScrollRestore() {
		if (this._restoreScheduled) {
			return;
		}
		this._restoreScheduled = true;
		const restore = () => {
			this._restoreScheduled = false;
			this._reapplyScroll();
			this._updateArrows();
		};
		// The new DOM is attached after getDom() returns. With no animation
		// that happens before the next frame; with a fade it happens after
		// the hide half of the transition.
		const speed = Number(this.config.animationSpeed) || 0;
		if (speed > 0) {
			setTimeout(restore, speed + 50);
		} else {
			// eslint-disable-next-line no-undef
			requestAnimationFrame(restore);
		}
	},

	// Re-apply the preserved scroll position as images finish loading (their
	// heights only become final then, which can clamp an early restore).
	_reapplyScroll() {
		if (!this._pendingScrollTop) {
			return;
		}
		const scroller = this._scrollElement();
		if (!scroller) {
			return;
		}
		if (scroller.scrollTop < this._pendingScrollTop) {
			scroller.scrollTop = this._pendingScrollTop;
		}
		if (scroller.scrollTop >= this._pendingScrollTop) {
			this._pendingScrollTop = 0;
		}
	},

	_updateArrows() {
		const scroller = this._scrollElement();
		const up = this._arrowButton('up');
		const down = this._arrowButton('down');
		if (!scroller || !up || !down) {
			return;
		}

		// Small epsilon so sub-pixel rounding does not flash an arrow.
		const epsilon = 2;
		const overflowing = scroller.scrollHeight > scroller.clientHeight + epsilon;
		up.hidden = !(overflowing && scroller.scrollTop > epsilon);
		down.hidden = !(overflowing && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - epsilon);
	},

	_scrollByViewport(direction) {
		const scroller = this._scrollElement();
		if (!scroller) {
			return;
		}
		const delta = (direction === 'down' ? 1 : -1) * scroller.clientHeight;
		if (typeof scroller.scrollBy === 'function') {
			scroller.scrollBy({top: delta, behavior: 'smooth'});
		} else {
			scroller.scrollTop += delta;
		}
	},

	// Drag-to-scroll fallback. Native touch scrolling is left alone: for a
	// touch pointer we only take over if the container never moved (i.e. the
	// device is being delivered as a mouse and no native pan happened).
	_onPointerDown(event) {
		if (event.button !== undefined && event.button !== 0) {
			return;
		}
		const scroller = this._scrollElement();
		if (!scroller) {
			return;
		}
		this._drag = {
			id: event.pointerId,
			pointerType: event.pointerType,
			startY: event.clientY,
			startTop: scroller.scrollTop,
			active: false,
			moved: false
		};
	},

	_onPointerMove(event) {
		const drag = this._drag;
		if (!drag || event.pointerId !== drag.id) {
			return;
		}
		const scroller = this._scrollElement();
		if (!scroller) {
			return;
		}
		const dy = event.clientY - drag.startY;
		if (!drag.active) {
			if (Math.abs(dy) < 8) {
				return;
			}
			// Native touch scrolling already moved us: let the browser have it.
			if (drag.pointerType === 'touch' && scroller.scrollTop !== drag.startTop) {
				this._drag = null;
				return;
			}
			drag.active = true;
		}
		// Another move after we started: if touch native scrolling has now
		// taken over (and it wasn't us), step aside.
		if (!drag.moved && drag.pointerType === 'touch' && scroller.scrollTop !== drag.startTop) {
			this._drag = null;
			return;
		}
		drag.moved = true;
		scroller.scrollTop = drag.startTop - dy;
		if (event.cancelable) {
			event.preventDefault();
		}
	},

	_endPointerDrag(event) {
		if (this._drag && event.pointerId === this._drag.id) {
			this._drag = null;
		}
	},

	// ---------------------------------------------------------------
	// DOM building
	// ---------------------------------------------------------------

	_buildArrowButton(direction) {
		// eslint-disable-next-line no-undef
		const button = document.createElement('button');
		button.type = 'button';
		button.className = `comics-arrow comics-arrow-${direction}`;
		button.setAttribute('aria-label', direction === 'down' ? 'Scroll comics down' : 'Scroll comics up');
		button.hidden = true;
		button.append(this._buildChevron(direction));
		button.addEventListener('click', () => this._scrollByViewport(direction));
		return button;
	},

	// A short, centred chevron (the text glyphs were tall and sat off-centre).
	_buildChevron(direction) {
		const svgNs = 'http://www.w3.org/2000/svg';
		// eslint-disable-next-line no-undef
		const svg = document.createElementNS(svgNs, 'svg');
		svg.setAttribute('viewBox', '0 0 24 24');
		svg.setAttribute('aria-hidden', 'true');
		svg.setAttribute('focusable', 'false');
		// eslint-disable-next-line no-undef
		const path = document.createElementNS(svgNs, 'path');
		path.setAttribute('d', direction === 'down' ? 'M6 9l6 6 6-6' : 'M6 15l6-6 6 6');
		path.setAttribute('fill', 'none');
		path.setAttribute('stroke', 'currentColor');
		path.setAttribute('stroke-width', '2.5');
		path.setAttribute('stroke-linecap', 'round');
		path.setAttribute('stroke-linejoin', 'round');
		svg.append(path);
		return svg;
	},

	_buildTile(feed, index) {
		const state = this.feedStates[index] || this._newFeedState();

		// eslint-disable-next-line no-undef
		const tile = document.createElement('div');
		tile.className = 'comic-tile';
		if (feed && feed.halfWidth) {
			tile.classList.add('is-half');
		}
		if (state.stale) {
			tile.classList.add('is-stale');
		}

		const titlebar = this._buildTitlebar(feed, state);
		if (titlebar) {
			tile.append(titlebar);
		}
		tile.append(this._buildBody(state, index));
		return tile;
	},

	_feedName(feed, state) {
		if (feed && typeof feed.title === 'string' && feed.title.trim()) {
			return feed.title.trim();
		}
		if (state.comic) {
			return state.comic.title || state.comic.itemTitle || 'Daily Comic';
		}
		return '';
	},

	_buildTitlebar(feed, state) {
		// eslint-disable-next-line no-undef
		const bar = document.createElement('div');
		bar.className = 'comic-titlebar';

		// eslint-disable-next-line no-undef
		const text = document.createElement('div');
		text.className = 'comic-title-text';

		const name = this._feedName(feed, state);
		const showTitle = feed && typeof feed.showTitle === 'boolean' ? feed.showTitle : this.config.showTitle;
		if (showTitle && name) {
			// eslint-disable-next-line no-undef
			const title = document.createElement('div');
			title.className = 'comic-title';
			title.textContent = name;
			text.append(title);

			// Archive strips also carry their own title (some jokes depend
			// on it); RSS tiles keep the plain nameplate.
			if (state.comic && state.comic.showItemTitle && state.comic.itemTitle && state.comic.itemTitle !== name) {
				// eslint-disable-next-line no-undef
				const itemTitle = document.createElement('div');
				itemTitle.className = 'comic-item-title';
				itemTitle.textContent = state.comic.itemTitle;
				text.append(itemTitle);
			}

			if (this.config.showDate && state.comic && state.comic.date) {
				const when = new Date(state.comic.date);
				if (!Number.isNaN(when.getTime())) {
					// eslint-disable-next-line no-undef
					const date = document.createElement('div');
					date.className = 'comic-date';
					date.textContent = when.toLocaleDateString(undefined, {
						year: 'numeric', month: 'short', day: 'numeric'
					});
					text.append(date);
				}
			}

			if (state.comic && state.comic.attribution) {
				// eslint-disable-next-line no-undef
				const attribution = document.createElement('div');
				attribution.className = 'comic-attribution';
				attribution.textContent = state.comic.attribution;
				text.append(attribution);
			}
		}

		if (text.childNodes.length) {
			bar.append(text);
		}

		if (state.stale) {
			// eslint-disable-next-line no-undef
			const stale = document.createElement('div');
			stale.className = 'comic-stale';
			stale.textContent = 'stale';
			bar.append(stale);
		}

		return bar.childNodes.length ? bar : null;
	},

	_buildBody(state, index) {
		// eslint-disable-next-line no-undef
		const body = document.createElement('div');
		body.className = 'comic-body';

		const feed = this.sources[index];
		if (state.comic && feed && feed.showOnlyToday && state.comic.publishedToday === false) {
			// This feed didn't publish today (e.g. FoxTrot is Sundays
			// only): show a placeholder instead of keeping its previous
			// strip up all week. The helper stamps publishedToday on
			// every comic it sends.
			// eslint-disable-next-line no-undef
			const placeholder = document.createElement('div');
			placeholder.className = 'comic-fallback';
			placeholder.textContent = `No new ${this._feedName(feed, state)} today`;
			body.append(placeholder);
		} else if (state.comic) {
			const imageUrl = state.imageFailed ? null : this._safeImageUrl(state.comic.imageUrl);

			if (imageUrl) {
				const image = this._buildImage(imageUrl, state, index);
				if (state.comic.caption) {
					// Caption printed underneath the strip (e.g. The Far
					// Side, from its JSON Feed content_html): plain text
					// under the image, never injected HTML.
					// eslint-disable-next-line no-undef
					const figure = document.createElement('div');
					figure.className = 'comic-figure';
					figure.append(image);
					// eslint-disable-next-line no-undef
					const caption = document.createElement('div');
					caption.className = 'comic-caption';
					caption.textContent = state.comic.caption;
					figure.append(caption);
					body.append(figure);
				} else {
					body.append(image);
				}
			} else {
				// No extractable image (F7) or a failed image load (F8):
				// plain text, never a broken-image icon.
				// eslint-disable-next-line no-undef
				const fallback = document.createElement('div');
				fallback.className = 'comic-fallback';
				fallback.textContent = state.imageFailed
					? 'Comic unavailable'
					: (state.comic.caption || state.comic.itemTitle || state.comic.title || 'No comic image available');
				body.append(fallback);
			}
		} else if (state.error) {
			// eslint-disable-next-line no-undef
			const error = document.createElement('div');
			error.className = 'comic-error';
			error.textContent = state.error;
			body.append(error);
		} else {
			// eslint-disable-next-line no-undef
			const loading = document.createElement('div');
			loading.className = 'comic-status';
			loading.textContent = 'Loading …';
			body.append(loading);
		}

		return body;
	},

	_buildImage(url, state, index) {
		// eslint-disable-next-line no-undef
		const img = document.createElement('img');
		img.className = 'comic-image';
		img.src = url;
		img.draggable = false;
		img.alt = state.comic.itemTitle || state.comic.title || 'Daily comic';
		img.referrerPolicy = 'no-referrer';
		img.addEventListener('load', () => {
			this._reapplyScroll();
			this._updateArrows();
		});
		img.addEventListener('error', () => {
			const current = this.feedStates[index];
			if (!current || current.imageFailed) {
				return;
			}
			current.imageFailed = true;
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
