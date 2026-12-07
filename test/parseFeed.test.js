/* MMM-DailyComics parsing tests (node:test).
 *
 * Run from the module folder: npm test
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parseFeed, firstImgSrc, resolveUrl, htmlToText } = require('../parseFeed');

function fixture(name) {
	return fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
}

test('RSS 2.0 enclosure: selects the newest item', () => {
	const comic = parseFeed(fixture('rss2-enclosure.xml'), 'https://example.com/comics.rss');

	assert.equal(comic.feedTitle, 'Test Comics');
	assert.equal(comic.itemTitle, 'Newest strip');
	assert.equal(comic.imageUrl, 'https://cdn.example.com/newest.jpg');
	assert.equal(comic.link, 'https://example.com/comics/newest');
	assert.equal(comic.date, '2024-01-02T00:00:00.000Z');
	assert.equal(comic.caption, null); // captions only come from JSON Feed content_html
});

test('Atom: <img> inside content', () => {
	const comic = parseFeed(fixture('atom-content.xml'), 'https://example.com/atom.xml');

	assert.equal(comic.feedTitle, 'Atom Comics');
	assert.equal(comic.itemTitle, 'Atom strip');
	assert.equal(comic.imageUrl, 'https://cdn.example.com/atom.png');
	assert.equal(comic.link, 'https://example.com/atom/strip');
	assert.equal(comic.date, '2024-02-03T00:00:00.000Z');
});

test('RSS 2.0: <img> inside a CDATA description', () => {
	const comic = parseFeed(fixture('cdata-description.xml'), 'https://example.com/comics.rss');

	assert.equal(comic.imageUrl, 'https://cdn.example.com/cdata.gif');
});

test('relative image URLs resolve against the feed URL', () => {
	const comic = parseFeed(fixture('relative-image.xml'), 'https://example.com/feeds/comic.rss');

	assert.equal(comic.imageUrl, 'https://example.com/strips/relative.png');
	assert.equal(comic.link, null);
});

test('item without an image yields imageUrl null but keeps its title', () => {
	const comic = parseFeed(fixture('no-image.xml'), 'https://example.com/comics.rss');

	assert.equal(comic.imageUrl, null);
	assert.equal(comic.itemTitle, 'Just words');
	assert.equal(comic.link, 'https://example.com/text');
});

test('a newer text notice does not hide the last real strip', () => {
	const comic = parseFeed(fixture('newest-is-notice.xml'), 'https://example.com/comics.rss');

	assert.equal(comic.itemTitle, 'Last real strip');
	assert.equal(comic.imageUrl, 'https://cdn.example.com/last.png');
	assert.equal(comic.date, '2024-01-08T00:00:00.000Z');
});

test('when no item has an image, the newest item is shown as text', () => {
	const comic = parseFeed(fixture('text-only.xml'), 'https://example.com/comics.rss');

	assert.equal(comic.itemTitle, 'Newer words');
	assert.equal(comic.imageUrl, null);
});

test('media:content wins over a description <img>', () => {
	const comic = parseFeed(fixture('media-content.xml'), 'https://example.com/comics.rss');

	assert.equal(comic.imageUrl, 'https://cdn.example.com/media.jpg');
});

test('non-http image URLs are rejected', () => {
	const comic = parseFeed(fixture('unsafe-image.xml'), 'https://example.com/comics.rss');

	assert.equal(comic.imageUrl, null);
});

test('malformed XML throws a readable error', () => {
	assert.throws(
		() => parseFeed(fixture('malformed.xml'), 'https://example.com/comics.rss'),
		/Invalid feed XML/
	);
});

test('empty input throws', () => {
	assert.throws(() => parseFeed('', 'https://example.com/comics.rss'), /no XML/);
});

test('firstImgSrc handles quoted and unquoted attributes', () => {
	assert.equal(firstImgSrc('<img src="a.png">'), 'a.png');
	assert.equal(firstImgSrc("<img alt='x' src='b.png'>"), 'b.png');
	assert.equal(firstImgSrc('<img src=c.png>'), 'c.png');
	assert.equal(firstImgSrc('<p>no image</p>'), null);
});

test('resolveUrl accepts http(s) and rejects everything else', () => {
	assert.equal(resolveUrl('/a.png', 'https://example.com/feed'), 'https://example.com/a.png');
	assert.equal(resolveUrl('http://example.com/a.png', 'https://example.com/feed'), 'http://example.com/a.png');
	assert.equal(resolveUrl('javascript:alert(1)', 'https://example.com/feed'), null);
	assert.equal(resolveUrl('data:image/png;base64,AAAA', 'https://example.com/feed'), null);
	assert.equal(resolveUrl('', 'https://example.com/feed'), null);
});

test('JSON Feed: newest item with an image wins; caption comes from content_html', () => {
	const comic = parseFeed(fixture('json-feed-content.json'), 'https://dyn.tedder.me/rss/farside/daily.json');

	assert.equal(comic.feedTitle, 'Far Side scraped daily feed');
	assert.equal(comic.itemTitle, '');
	// The Dec 8 text-only notice must not hide the Dec 7 strip.
	assert.equal(comic.imageUrl, 'https://cdn.example.com/newest.jpg');
	assert.equal(comic.link, 'https://www.thefarside.com/2026/12/07/0');
	assert.equal(comic.date, '2026-12-07T07:45:35.000Z');
	assert.equal(comic.caption, '“First” & foremost Second line');
});

test('JSON Feed without any image falls back to the newest item and its text', () => {
	const json = JSON.stringify({
		version: 'https://jsonfeed.org/version/1',
		title: 'Text only',
		items: [
			{date_published: '2026-12-06T00:00:00+00:00', url: 'https://example.com/older', content_html: '<p>Older text</p>'},
			{date_published: '2026-12-07T00:00:00+00:00', url: 'https://example.com/newer', content_html: '<p>Just text</p>'}
		]
	});
	const comic = parseFeed(json, 'https://example.com/feed.json');

	assert.equal(comic.imageUrl, null);
	assert.equal(comic.caption, 'Just text');
	assert.equal(comic.date, '2026-12-07T00:00:00.000Z');
});

test('malformed JSON throws a JSON feed error', () => {
	assert.throws(() => parseFeed('{not json', 'https://example.com/feed.json'), /Invalid JSON feed/);
	assert.throws(() => parseFeed('{"nope": true}', 'https://example.com/feed.json'), /Unrecognized JSON feed/);
});

test('htmlToText strips tags and scripts, decodes entities, collapses whitespace', () => {
	assert.equal(htmlToText('<p>a<br>b &amp; c</p><script>evil()</script>'), 'a b & c');
	assert.equal(htmlToText('<img src="x.jpg"><br />Animal lures'), 'Animal lures');
	assert.equal(htmlToText(''), '');
	assert.equal(htmlToText(null), '');
});
