/* MMM-DailyComics refresh scheduling tests (node:test).
 *
 * Run from the module folder: npm test
 *
 * All dates are built with the local Date constructor (year, month,
 * day, ...) so the assertions hold in any timezone — including on US
 * DST transition days, where they pin the *local wall-clock* fields of
 * the next occurrence rather than absolute durations.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const {
	DEFAULT_REFRESH_AT,
	parseRefreshAt,
	normalizeRefreshAt,
	nextRefreshAt,
	msUntilNextRefreshAt,
	isPublishedToday
} = require('../schedule');

// Mon 2026-12-07, local time.
function at(day, hours, minutes = 0, seconds = 0, ms = 0) {
	return new Date(2026, 11, day, hours, minutes, seconds, ms);
}

test('parseRefreshAt accepts valid HH:MM values', () => {
	assert.deepEqual(parseRefreshAt('06:00'), {hours: 6, minutes: 0, label: '06:00'});
	assert.deepEqual(parseRefreshAt('6:05'), {hours: 6, minutes: 5, label: '06:05'});
	assert.deepEqual(parseRefreshAt('00:00'), {hours: 0, minutes: 0, label: '00:00'});
	assert.deepEqual(parseRefreshAt('23:59'), {hours: 23, minutes: 59, label: '23:59'});
	assert.equal(parseRefreshAt(' 06:30 ').label, '06:30');
});

test('parseRefreshAt rejects invalid values', () => {
	for (const bad of ['24:00', '06:60', '6pm', '06:00:00', '', 'noon', null, undefined, 6, {}, []]) {
		assert.equal(parseRefreshAt(bad), null, `expected null for ${JSON.stringify(bad)}`);
	}
});

test('normalizeRefreshAt falls back to the default for invalid values', () => {
	assert.equal(DEFAULT_REFRESH_AT, '06:00');
	assert.equal(normalizeRefreshAt('18:45'), '18:45');
	assert.equal(normalizeRefreshAt('6:5'), '06:00'); // single-digit minutes are not accepted
	assert.equal(normalizeRefreshAt('bogus'), '06:00');
	assert.equal(normalizeRefreshAt(undefined), '06:00');
	assert.equal(normalizeRefreshAt(null), '06:00');
});

test('before the time today: next refresh is today', () => {
	const next = nextRefreshAt('06:00', at(7, 5, 30));
	assert.equal(next.getFullYear(), 2026);
	assert.equal(next.getMonth(), 11);
	assert.equal(next.getDate(), 7);
	assert.equal(next.getHours(), 6);
	assert.equal(next.getMinutes(), 0);
	assert.equal(next.getSeconds(), 0);
	assert.equal(next.getMilliseconds(), 0);
});

test('after the time today: next refresh is tomorrow', () => {
	const next = nextRefreshAt('06:00', at(7, 7, 0));
	assert.equal(next.getDate(), 8);
	assert.equal(next.getHours(), 6);
	assert.equal(next.getMinutes(), 0);
});

test('exactly at the time counts as already reached (next is tomorrow)', () => {
	const next = nextRefreshAt('06:00', at(7, 6, 0));
	assert.equal(next.getDate(), 8);
	assert.equal(next.getHours(), 6);
});

test('one millisecond before the time still fires today', () => {
	const now = at(7, 5, 59, 59, 999);
	assert.equal(nextRefreshAt('06:00', now).getDate(), 7);
	assert.equal(msUntilNextRefreshAt('06:00', now), 1);
});

test('msUntilNextRefreshAt matches the constructed local times', () => {
	assert.equal(msUntilNextRefreshAt('06:00', at(7, 5, 0)), 60 * 60 * 1000);
	assert.equal(msUntilNextRefreshAt('06:00', at(7, 6, 0)), 24 * 60 * 60 * 1000);
	assert.equal(msUntilNextRefreshAt('23:30', at(7, 23, 0)), 30 * 60 * 1000);
});

test('midnight refreshAt rolls to the next day at exactly midnight', () => {
	const next = nextRefreshAt('00:00', at(7, 0, 0));
	assert.equal(next.getDate(), 8);
	assert.equal(next.getHours(), 0);
	assert.equal(next.getMinutes(), 0);
	assert.equal(nextRefreshAt('00:00', at(7, 23, 59)).getDate(), 8);
});

test('month and year boundaries roll over', () => {
	const next = nextRefreshAt('06:00', new Date(2026, 11, 31, 7, 0));
	assert.equal(next.getFullYear(), 2027);
	assert.equal(next.getMonth(), 0);
	assert.equal(next.getDate(), 1);
	assert.equal(next.getHours(), 6);
});

test('invalid refreshAt falls back to 06:00 for the next occurrence', () => {
	const next = nextRefreshAt('bogus', at(7, 5, 0));
	assert.equal(next.getDate(), 7);
	assert.equal(next.getHours(), 6);
	assert.equal(nextRefreshAt(undefined, at(7, 5, 0)).getHours(), 6);
});

test('invalid "now" still yields a valid future occurrence at the configured time', () => {
	const next = nextRefreshAt('06:00', new Date('junk'));
	assert.equal(Number.isNaN(next.getTime()), false);
	assert.equal(next.getHours(), 6);
	assert.equal(next.getMinutes(), 0);
	assert.ok(msUntilNextRefreshAt('06:00', new Date('junk')) > 0);
});

test('DST transition days still fire at the configured local wall-clock time', () => {
	// US spring-forward 2026-03-08 and fall-back 2026-11-01. In other
	// timezones these are ordinary days; either way the next 06:00 is
	// the same local date before 06:00, or the next date after it.
	const springMorning = new Date(2026, 2, 8, 1, 0);
	const springNext = nextRefreshAt('06:00', springMorning);
	assert.equal(springNext.getDate(), 8);
	assert.equal(springNext.getHours(), 6);
	assert.equal(springNext.getMinutes(), 0);

	const fallMorning = new Date(2026, 10, 1, 0, 30);
	const fallNext = nextRefreshAt('06:00', fallMorning);
	assert.equal(fallNext.getDate(), 1);
	assert.equal(fallNext.getHours(), 6);
	assert.equal(fallNext.getMinutes(), 0);

	// The delay stays positive and within ~25 h even across a transition.
	for (const now of [springMorning, fallMorning, at(7, 6, 0), at(7, 23, 59)]) {
		const delay = msUntilNextRefreshAt('06:00', now);
		assert.ok(delay > 0, `delay ${delay} should be positive`);
		assert.ok(delay <= 25 * 60 * 60 * 1000, `delay ${delay} should be <= 25h`);
	}
});

test('isPublishedToday compares the strip UTC date with the local date', () => {
	// comiccaster/GoComics stamp strips 00:00 UTC on their calendar date.
	const stripOn = day => new Date(Date.UTC(2026, 11, day, 0, 0, 0)).toISOString();

	const monday = new Date(2026, 11, 7, 6, 0); // local Mon Dec 7
	assert.equal(isPublishedToday(stripOn(7), monday), true);
	assert.equal(isPublishedToday(stripOn(6), monday), false);
	assert.equal(isPublishedToday(stripOn(8), monday), false);

	// The FoxTrot case: Sunday's strip is "today" on Sunday, not after.
	const sunday = new Date(2026, 11, 6, 6, 0);
	assert.equal(isPublishedToday(stripOn(6), sunday), true);
	assert.equal(isPublishedToday(stripOn(6), monday), false);

	// xkcd-style 05:00 UTC stamps count on their UTC calendar date.
	assert.equal(isPublishedToday('2026-12-07T05:00:00.000Z', monday), true);
	assert.equal(isPublishedToday('2026-12-04T05:00:00.000Z', monday), false);

	// Late in the local evening still counts as the same local date.
	assert.equal(isPublishedToday(stripOn(7), new Date(2026, 11, 7, 23, 30)), true);
});

test('isPublishedToday rejects missing or invalid dates', () => {
	const now = new Date(2026, 11, 7, 6, 0);
	for (const bad of [null, undefined, '', 'junk', NaN]) {
		assert.equal(isPublishedToday(bad, now), false, `expected false for ${String(bad)}`);
	}
});
