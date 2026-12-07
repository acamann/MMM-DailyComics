/* MMM-DailyComics feed parsing
 *
 * Pure RSS 2.0 / Atom parsing, kept out of node_helper.js so it can be
 * unit-tested with node:test (no MagicMirror runtime needed).
 *
 * node_helper.js fetches the feed and hands the raw XML to parseFeed();
 * the result is a plain record that crosses the socket to the front end.
 */

const { XMLParser, XMLValidator } = require('fast-xml-parser');

// Keep every value as text: a comic titled "2025" or a date fragment must
// never be coerced to a number.
const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: '@_',
	parseTagValue: false,
	parseAttributeValue: false,
	trimValues: true
});

const IMG_SRC_RE = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|bmp|svg)(?:[?#]|$)/i;

function asArray(value) {
	if (value === undefined || value === null) {
		return [];
	}
	return Array.isArray(value) ? value : [value];
}

function attr(node, name) {
	return node && typeof node === 'object' ? node[`@_${name}`] : undefined;
}

// Text of a parsed node. fast-xml-parser wraps mixed content in #text, so
// plain text, CDATA and attribute-bearing tags all end up readable here.
function text(value) {
	if (value === undefined || value === null) {
		return '';
	}
	if (typeof value === 'string') {
		return value.trim();
	}
	if (typeof value === 'number' || typeof value === 'boolean') {
		return String(value);
	}
	if (Array.isArray(value)) {
		return value.map(text).filter(Boolean).join(' ').trim();
	}
	if (typeof value === 'object') {
		return text(value['#text']);
	}
	return '';
}

// Flatten an item's HTML-ish content back to a string. CDATA and escaped
// HTML arrive as text; Atom xhtml arrives as a parsed tree, where <img>
// has become an object with an @_src attribute.
function collectHtml(node) {
	if (node === undefined || node === null) {
		return '';
	}
	if (typeof node === 'string') {
		return node;
	}
	if (typeof node === 'number' || typeof node === 'boolean') {
		return String(node);
	}
	if (Array.isArray(node)) {
		return node.map(collectHtml).join(' ');
	}
	if (typeof node !== 'object') {
		return '';
	}

	let out = '';
	for (const [key, value] of Object.entries(node)) {
		if (key === '#text') {
			out += ` ${collectHtml(value)}`;
		} else if (key === 'img') {
			for (const img of asArray(value)) {
				const src = attr(img, 'src');
				if (src) {
					out += ` <img src="${src}">`;
				}
			}
		} else if (!key.startsWith('@_')) {
			out += ` ${collectHtml(value)}`;
		}
	}
	return out;
}

function firstImgSrc(html) {
	const match = IMG_SRC_RE.exec(html || '');
	if (!match) {
		return null;
	}
	return (match[1] || match[2] || match[3] || '').trim() || null;
}

const NAMED_ENTITIES = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' '
};

function decodeHtmlEntities(value) {
	return String(value).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, entity) => {
		if (entity.startsWith('#x') || entity.startsWith('#X')) {
			const code = Number.parseInt(entity.slice(2), 16);
			return Number.isNaN(code) ? match : String.fromCodePoint(code);
		}
		if (entity.startsWith('#')) {
			const code = Number.parseInt(entity.slice(1), 10);
			return Number.isNaN(code) ? match : String.fromCodePoint(code);
		}
		return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, entity) ? NAMED_ENTITIES[entity] : match;
	});
}

// Plain text of an HTML fragment: tags (and script/style blocks) removed,
// entities decoded, whitespace collapsed. JSON Feed items carry their
// caption as text alongside the <img> in content_html (e.g. The Far
// Side's printed caption underneath the strip); the front end renders
// this via textContent, never as HTML.
function htmlToText(html) {
	if (!html) {
		return '';
	}
	const withoutBlocks = String(html)
		.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
		.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
		.replace(/<[^>]*>/g, ' ');
	return decodeHtmlEntities(withoutBlocks).replace(/\s+/g, ' ').trim();
}

// Resolve against the feed URL and accept only http(s). Anything else
// (javascript:, data:, malformed) is dropped rather than rendered.
function resolveUrl(raw, baseUrl) {
	if (!raw) {
		return null;
	}

	let url;
	try {
		url = new URL(raw, baseUrl || undefined);
	} catch {
		try {
			url = new URL(raw);
		} catch {
			return null;
		}
	}

	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		return null;
	}
	return url.href;
}

function looksLikeImage(url) {
	return IMAGE_EXT_RE.test(url || '');
}

function enclosureImage(item) {
	for (const enclosure of asArray(item.enclosure)) {
		const url = attr(enclosure, 'url');
		const type = (attr(enclosure, 'type') || '').toLowerCase();
		if (!url) {
			continue;
		}
		if (type.startsWith('image/') || (!type && looksLikeImage(url))) {
			return url;
		}
	}
	return null;
}

function mediaImage(item) {
	// Preference order per the PRD: media:content, then media:thumbnail.
	for (const key of ['media:content', 'media:thumbnail']) {
		for (const media of asArray(item[key])) {
			const url = attr(media, 'url');
			if (!url) {
				continue;
			}
			const type = (attr(media, 'type') || '').toLowerCase();
			const medium = (attr(media, 'medium') || '').toLowerCase();
			if (!type && !medium) {
				return url;
			}
			if (type.startsWith('image/') || medium === 'image') {
				return url;
			}
		}
	}
	return null;
}

function descriptionImage(item) {
	// content:encoded / description (RSS) then content / summary (Atom).
	const html = [item['content:encoded'], item.description, item.content, item.summary]
		.map(collectHtml)
		.join('\n');
	return firstImgSrc(html);
}

function itemDateRaw(item) {
	return text(item.pubDate)
		|| text(item.updated)
		|| text(item['dc:date'])
		|| text(item.published);
}

function normalizeDate(raw) {
	if (!raw) {
		return null;
	}
	const ms = Date.parse(raw);
	return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

// Newest first by pubDate / updated / dc:date. Undated items keep their
// feed order after the dated ones (Array#sort is stable).
function newestFirst(items) {
	return items
		.map((item, index) => ({item, index, ms: Date.parse(itemDateRaw(item))}))
		.sort((a, b) => {
			const aMs = Number.isNaN(a.ms) ? -Infinity : a.ms;
			const bMs = Number.isNaN(b.ms) ? -Infinity : b.ms;
			return aMs === bMs ? a.index - b.index : bMs - aMs;
		})
		.map(entry => entry.item);
}

function itemImage(item) {
	return enclosureImage(item)
		|| mediaImage(item)
		|| descriptionImage(item);
}

// The newest item that actually carries a strip. A feed can publish
// non-comic notices (e.g. "this feed is retiring") as its newest item;
// showing the last real strip beats blanking the tile on a text notice.
// If no item has an image, the newest item is used and its title shown
// as text (F7).
function selectItem(items) {
	const ordered = newestFirst(items);
	return ordered.find(item => itemImage(item)) || ordered[0] || null;
}

function itemLink(item, feedUrl) {
	const links = asArray(item.link);
	let raw = '';

	for (const link of links) {
		if (typeof link === 'string') {
			raw = link;
			break;
		}
		const href = attr(link, 'href');
		const rel = attr(link, 'rel');
		if (href && (!rel || rel === 'alternate')) {
			raw = href;
			break;
		}
		if (href && !raw) {
			raw = href;
		}
	}

	return resolveUrl(raw, feedUrl);
}

// Feed roots: RSS 2.0 (rss.channel), Atom (feed), RSS 1.0/RDF (rdf:RDF).
function readFeed(doc) {
	if (doc.rss && doc.rss.channel) {
		const channel = doc.rss.channel;
		return {
			title: text(channel.title),
			items: asArray(channel.item)
		};
	}

	if (doc.feed) {
		return {
			title: text(doc.feed.title),
			items: asArray(doc.feed.entry)
		};
	}

	if (doc['rdf:RDF']) {
		const rdf = doc['rdf:RDF'];
		return {
			title: text(rdf.channel && rdf.channel.title),
			items: asArray(rdf.item)
		};
	}

	throw new Error('Unrecognized feed format: expected RSS 2.0 or Atom XML.');
}

// JSON Feed (jsonfeed.org v1) support, e.g. the Far Side daily feed at
// dyn.tedder.me/rss/farside/daily.json. Items carry an `image` field and
// a content_html holding the <img> plus the strip's printed caption
// underneath it; the caption text is returned separately (as plain text)
// so the front end can render it below the image. Selection mirrors the
// XML path: newest item that actually carries a strip image wins.
function jsonItemImage(item) {
	const image = typeof item.image === 'string' ? item.image.trim() : '';
	return image || firstImgSrc(item.content_html) || firstImgSrc(item.summary) || null;
}

function parseJsonFeed(doc, feedUrl) {
	if (!doc || typeof doc !== 'object' || !Array.isArray(doc.items)) {
		throw new Error('Unrecognized JSON feed format: expected a JSON Feed object with an items array.');
	}

	const entries = doc.items.map((raw, index) => {
		const item = raw && typeof raw === 'object' ? raw : {};
		const published = typeof item.date_published === 'string' ? item.date_published.trim() : '';
		const modified = typeof item.date_modified === 'string' ? item.date_modified.trim() : '';
		return {item, index, ms: Date.parse(published || modified), image: jsonItemImage(item)};
	});
	const ordered = entries.slice().sort((a, b) => {
		const aMs = Number.isNaN(a.ms) ? -Infinity : a.ms;
		const bMs = Number.isNaN(b.ms) ? -Infinity : b.ms;
		return aMs === bMs ? a.index - b.index : bMs - aMs;
	});
	const selected = ordered.find(entry => entry.image) || ordered[0] || null;
	if (!selected) {
		throw new Error('Feed contains no comic items.');
	}

	const item = selected.item;
	const published = typeof item.date_published === 'string' ? item.date_published.trim() : '';
	const modified = typeof item.date_modified === 'string' ? item.date_modified.trim() : '';
	const link = (typeof item.url === 'string' && item.url.trim()) || (typeof item.external_url === 'string' ? item.external_url.trim() : '');

	return {
		feedTitle: typeof doc.title === 'string' ? doc.title.trim() : '',
		itemTitle: typeof item.title === 'string' ? item.title.trim() : '',
		imageUrl: resolveUrl(selected.image, feedUrl),
		link: resolveUrl(link, feedUrl),
		date: normalizeDate(published || modified),
		// The full content_html text (tags stripped), for feeds whose
		// caption is printed underneath the strip. Null when there is none.
		caption: htmlToText(item.content_html) || htmlToText(item.content_text) || null
	};
}

/**
 * Parse a comic RSS/Atom/JSON feed.
 *
 * @param {string} xml     raw feed XML or JSON
 * @param {string} feedUrl URL the feed was fetched from (for relative links)
 * @returns {{feedTitle: string, itemTitle: string, imageUrl: string|null, link: string|null, date: string|null, caption: string|null}}
 */
function parseFeed(xml, feedUrl) {
	if (typeof xml !== 'string' || !xml.trim()) {
		throw new Error('Feed returned no XML.');
	}

	// JSON Feed payloads arrive as JSON text, not XML.
	const trimmed = xml.trim();
	if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
		let doc;
		try {
			doc = JSON.parse(trimmed);
		} catch (err) {
			throw new Error(`Invalid JSON feed: ${err.message}`);
		}
		return parseJsonFeed(doc, feedUrl);
	}

	const validation = XMLValidator.validate(xml);
	if (validation !== true) {
		const detail = validation.err || {};
		throw new Error(`Invalid feed XML: ${detail.msg || 'parse error'}${detail.line ? ` (line ${detail.line})` : ''}`);
	}

	const doc = parser.parse(xml);
	const feed = readFeed(doc);
	const item = selectItem(feed.items);

	if (!item) {
		throw new Error('Feed contains no comic items.');
	}

	const rawImage = itemImage(item);

	return {
		feedTitle: feed.title,
		itemTitle: text(item.title),
		imageUrl: resolveUrl(rawImage, feedUrl),
		link: itemLink(item, feedUrl),
		date: normalizeDate(itemDateRaw(item)),
		caption: null
	};
}

module.exports = {
	parseFeed,
	// Exported for focused unit tests.
	firstImgSrc,
	resolveUrl,
	htmlToText
};
