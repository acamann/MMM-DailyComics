/* MMM-DailyComics archive parsing
 *
 * Pure helpers for generic archive mode: a served manifest (JSON) holds a
 * curated pool of comics — e.g. the kid-friendly xkcd set exported from
 * acamann/xkcd-kid-friendly — and the module shows one strip per day,
 * picked deterministically from the local calendar date, so every client
 * (and every refresh) agrees on today's strip without any state.
 *
 * Manifest shape (version 1):
 *   { version, generatedAt, source, count,
 *     attribution: {creator, license, licenseUrl, sourceUrl},
 *     rotation: {...},
 *     comics: [{num, title, date, imageUrl, sourceUrl, alt}] }
 *
 * Invalid entries (bad number/title/image URL) are dropped; a manifest with
 * no valid comics is an error the caller surfaces on that tile only.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function isHttpUrl(value) {
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:';
	} catch {
		return false;
	}
}

function parseServedManifest(manifest) {
	if (!manifest || typeof manifest !== 'object') {
		throw new Error('archive manifest is not an object');
	}
	const entries = Array.isArray(manifest.comics) ? manifest.comics : [];
	const comics = [];
	for (const entry of entries) {
		if (!entry || !Number.isInteger(entry.num) || entry.num <= 0) continue;
		const title = typeof entry.title === 'string' ? entry.title.trim() : '';
		if (!title) continue;
		if (!isHttpUrl(entry.imageUrl)) continue;
		comics.push({
			num: entry.num,
			title,
			date: typeof entry.date === 'string' ? entry.date : '',
			imageUrl: entry.imageUrl,
			sourceUrl: isHttpUrl(entry.sourceUrl) ? entry.sourceUrl : `https://xkcd.com/${entry.num}/`,
			alt: typeof entry.alt === 'string' ? entry.alt : ''
		});
	}
	comics.sort((a, b) => a.num - b.num);
	if (!comics.length) {
		throw new Error('archive manifest has no valid comics');
	}

	const rawAttribution =
		manifest.attribution && typeof manifest.attribution === 'object' ? manifest.attribution : {};
	const creator =
		typeof rawAttribution.creator === 'string' && rawAttribution.creator.trim()
			? rawAttribution.creator.trim()
			: 'Randall Munroe (xkcd.com)';
	const license =
		typeof rawAttribution.license === 'string' && rawAttribution.license.trim()
			? rawAttribution.license.trim()
			: 'CC BY-NC 2.5';
	return {
		comics,
		attribution: `${creator} · ${license}`,
		attributionInfo: {
			creator,
			license,
			licenseUrl: typeof rawAttribution.licenseUrl === 'string' ? rawAttribution.licenseUrl : '',
			sourceUrl: typeof rawAttribution.sourceUrl === 'string' ? rawAttribution.sourceUrl : ''
		}
	};
}

/** Whole days since the epoch for the date's LOCAL calendar day. */
function localDayNumber(date) {
	const d = date instanceof Date ? date : new Date(date);
	return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
}

/** Deterministic daily pick: comics[localDayNumber % comics.length]. */
function pickByLocalDate(comics, date = new Date()) {
	if (!Array.isArray(comics) || !comics.length) {
		throw new Error('cannot pick from an empty archive');
	}
	const dayNumber = localDayNumber(date);
	const index = ((dayNumber % comics.length) + comics.length) % comics.length;
	return { comic: comics[index], index, dayNumber };
}

module.exports = { parseServedManifest, pickByLocalDate, localDayNumber, isHttpUrl };
