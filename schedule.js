/* MMM-DailyComics daily refresh scheduling
 *
 * Pure wall-clock scheduling, kept out of node_helper.js so it can be
 * unit-tested with node:test (no MagicMirror runtime needed).
 *
 * The helper fetches every feed once per day at a fixed local time
 * (`refreshAt`, default 06:00 on the machine running node_helper.js)
 * instead of on a rolling interval anchored to process start. That keeps
 * the whole page coherent: every tile updates in the same morning fetch
 * and never flips mid-day when only some feeds have rolled over.
 *
 * Times are local wall-clock times, so computing the next occurrence with
 * local Date setters keeps the fetch at the configured time across DST
 * transitions (23 h / 25 h days). A refreshAt inside the spring-forward
 * gap (e.g. 02:30) resolves to the first valid time that morning, which
 * is the behaviour the Date constructor gives us for free.
 */

const DEFAULT_REFRESH_AT = '06:00';
const REFRESH_AT_RE = /^(\d{1,2}):(\d{2})$/;

function pad2(value) {
	return String(value).padStart(2, '0');
}

// Parse a "HH:MM" (24-hour) refresh time. Returns {hours, minutes, label}
// for valid values and null for anything else (non-string, out of range,
// wrong shape), so callers can fall back instead of crashing.
function parseRefreshAt(value) {
	if (typeof value !== 'string') {
		return null;
	}
	const match = REFRESH_AT_RE.exec(value.trim());
	if (!match) {
		return null;
	}
	const hours = Number(match[1]);
	const minutes = Number(match[2]);
	if (hours > 23 || minutes > 59) {
		return null;
	}
	return {hours, minutes, label: `${pad2(hours)}:${pad2(minutes)}`};
}

// Canonical "HH:MM" label for a configured refresh time; invalid or
// missing values fall back to the default.
function normalizeRefreshAt(value) {
	const parsed = parseRefreshAt(value);
	return parsed ? parsed.label : DEFAULT_REFRESH_AT;
}

function asValidDate(value) {
	const date = value instanceof Date ? value : new Date(value);
	return Number.isNaN(date.getTime()) ? new Date() : date;
}

// The next local occurrence of refreshAt strictly after `now`. An
// occurrence exactly at `now` counts as already reached — the fetch that
// is being scheduled *from* just happened at that time — so the result
// is always in the future (which also keeps a setTimeout delay > 0).
function nextRefreshAt(value, now) {
	const parsed = parseRefreshAt(value) || parseRefreshAt(DEFAULT_REFRESH_AT);
	const base = asValidDate(now);

	const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate(), parsed.hours, parsed.minutes, 0, 0);
	if (candidate <= base) {
		candidate.setDate(candidate.getDate() + 1);
	}
	return candidate;
}

// Milliseconds from `now` until the next refreshAt occurrence. Always
// positive and under ~25 h, well inside setTimeout's range.
function msUntilNextRefreshAt(value, now) {
	const base = asValidDate(now);
	return nextRefreshAt(value, base).getTime() - base.getTime();
}

// Whether a strip was published "today": the strip's UTC calendar date
// (comiccaster/GoComics feeds stamp strips 00:00 UTC on their calendar
// date; xkcd stamps 05:00 UTC) versus the local calendar date on the
// machine running node_helper.js. Supports per-feed `showOnlyToday`
// (e.g. FoxTrot publishes Sundays only, so its tile shows a placeholder
// on other days instead of Sunday's strip all week). Missing or invalid
// dates are never "today".
function isPublishedToday(dateValue, now) {
	const published = new Date(dateValue);
	if (Number.isNaN(published.getTime())) {
		return false;
	}
	const localNow = asValidDate(now);
	return published.getUTCFullYear() === localNow.getFullYear()
		&& published.getUTCMonth() === localNow.getMonth()
		&& published.getUTCDate() === localNow.getDate();
}

module.exports = {
	DEFAULT_REFRESH_AT,
	parseRefreshAt,
	normalizeRefreshAt,
	nextRefreshAt,
	msUntilNextRefreshAt,
	isPublishedToday
};
