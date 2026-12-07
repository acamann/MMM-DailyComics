/* MMM-DailyComics archive-mode tests (node:test).
 *
 * Run from the module folder: npm test
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseServedManifest, pickByLocalDate, localDayNumber } = require('../parseArchive');

const entry = num => ({
	num,
	title: `Strip ${num}`,
	date: '2026-01-01',
	imageUrl: `https://imgs.xkcd.com/comics/s${num}.png`,
	sourceUrl: `https://xkcd.com/${num}/`,
	alt: ''
});

test('parseServedManifest filters invalid entries and sorts by num', () => {
	const parsed = parseServedManifest({
		attribution: { creator: 'Randall Munroe (xkcd.com)', license: 'CC BY-NC 2.5' },
		comics: [
			entry(30),
			{ num: 10, title: 'Bad scheme', imageUrl: 'javascript:alert(1)' },
			entry(20),
			{ num: '40', title: 'String num', imageUrl: 'https://imgs.xkcd.com/x.png' },
			{ num: 50, title: '', imageUrl: 'https://imgs.xkcd.com/x.png' },
			null
		]
	});
	assert.deepEqual(parsed.comics.map(c => c.num), [20, 30]);
	assert.equal(parsed.attribution, 'Randall Munroe (xkcd.com) · CC BY-NC 2.5');
});

test('parseServedManifest defaults attribution and sourceUrl', () => {
	const parsed = parseServedManifest({ comics: [{ num: 7, title: 'Seven', imageUrl: 'https://imgs.xkcd.com/s.png' }] });
	assert.equal(parsed.comics[0].sourceUrl, 'https://xkcd.com/7/');
	assert.match(parsed.attribution, /Randall Munroe/);
	assert.match(parsed.attribution, /CC BY-NC 2\.5/);
});

test('parseServedManifest throws when no valid comics remain', () => {
	assert.throws(() => parseServedManifest({ comics: [] }), /no valid comics/);
	assert.throws(() => parseServedManifest(null), /not an object/);
});

test('pickByLocalDate is deterministic per local day and advances daily', () => {
	const comics = [entry(1), entry(2), entry(3)];
	const morning = new Date(2026, 11, 7, 0, 1);
	const evening = new Date(2026, 11, 7, 23, 59);
	assert.equal(pickByLocalDate(comics, morning).comic.num, pickByLocalDate(comics, evening).comic.num);

	const dayNumber = localDayNumber(morning);
	const expectedIndex = ((dayNumber % comics.length) + comics.length) % comics.length;
	assert.equal(pickByLocalDate(comics, morning).index, expectedIndex);

	const nextDay = new Date(2026, 11, 8, 12, 0);
	assert.equal(pickByLocalDate(comics, nextDay).index, (expectedIndex + 1) % comics.length);
});

test('pickByLocalDate wraps around the pool', () => {
	const comics = [entry(1), entry(2)];
	// Find a nearby local date whose day number lands on the last index.
	const base = new Date(2026, 0, 1, 12, 0);
	let wrapDate = null;
	for (let k = 0; k < 10 && !wrapDate; k++) {
		const candidate = new Date(base.getTime() + k * 86400000);
		if (localDayNumber(candidate) % comics.length === comics.length - 1) wrapDate = candidate;
	}
	assert.ok(wrapDate, 'expected to find a wrap-around date nearby');
	assert.equal(pickByLocalDate(comics, wrapDate).index, 1);
	const after = new Date(wrapDate.getFullYear(), wrapDate.getMonth(), wrapDate.getDate() + 1, 12, 0);
	assert.equal(pickByLocalDate(comics, after).index, 0);
});
