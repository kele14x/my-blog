import assert from 'node:assert/strict';
import test from 'node:test';
import {
	AU_KM, DAY_MS, MIN_TIME, MAX_TIME, earthPosition, moonPhaseIndex,
	parseTime, solarState, solarTerms,
} from '../src/lib/solar-system.ts';

test('the April 2024 solar eclipse has a nearly unilluminated new Moon', () => {
	const state = solarState(new Date('2024-04-08T18:21:00Z'));
	assert.equal(moonPhaseIndex(state.phase), 0);
	assert.ok(state.illuminated < 0.001);
	assert.ok(state.moonDistanceKM > 350_000 && state.moonDistanceKM < 370_000);
	assert.ok(state.sunDistanceAU > 0.99 && state.sunDistanceAU < 1.02);
	const offset = state.moon.map((value, index) => value - state.earth[index]);
	assert.ok(offset.reduce((sum, value, index) => sum + value * state.earth[index], 0) < 0);
});

test('the March 2024 full Moon is illuminated and opposite the Sun', () => {
	const state = solarState(new Date('2024-03-25T07:00:00Z'));
	assert.equal(moonPhaseIndex(state.phase), 4);
	assert.ok(state.illuminated > 0.999);
	const offset = state.moon.map((value, index) => value - state.earth[index]);
	assert.ok(offset.reduce((sum, value, index) => sum + value * state.earth[index], 0) > 0);
});

test('display scaling preserves real distances and a changing 3D lunar orbit', () => {
	for (const time of [MIN_TIME, Date.UTC(2026, 11, 24), MAX_TIME]) {
		const state = solarState(new Date(time));
		assert.ok([...state.earth, ...state.moon, state.earthRotation].every(Number.isFinite));
		assert.ok(Math.abs(Math.hypot(...state.earth) / 18 - state.sunDistanceAU) < 1e-12);
		const offset = state.moon.map((value, index) => value - state.earth[index]);
		assert.ok(Math.abs(Math.hypot(...offset) / 3 * 384_400 - state.moonDistanceKM) < 1e-8);
		assert.ok(state.moonDistanceKM > 340_000 && state.moonDistanceKM < 420_000);
		assert.ok(state.illuminated >= 0 && state.illuminated <= 1);
	}
	const date = new Date('2026-12-24T12:00:00Z');
	assert.notDeepEqual(solarState(date).moon, solarState(new Date(date.getTime() + DAY_MS)).moon);
	assert.equal(AU_KM, 149_597_870.7);
});

test('all eight lunar phase names wrap correctly at new Moon', () => {
	assert.deepEqual(Array.from({ length: 8 }, (_, index) => moonPhaseIndex(index * 45)), [0, 1, 2, 3, 4, 5, 6, 7]);
	assert.equal(moonPhaseIndex(359.9), 0);
	assert.equal(moonPhaseIndex(-0.1), 0);
	assert.equal(moonPhaseIndex(360), 0);
});

test('date input is interpreted as UTC and restricted to the supported years', () => {
	assert.equal(parseTime('2024-04-08T18:21'), Date.UTC(2024, 3, 8, 18, 21));
	assert.equal(parseTime('2024-04-08T18:21:30'), Date.UTC(2024, 3, 8, 18, 21, 30));
	assert.equal(parseTime('1900-01-01T00:00'), MIN_TIME);
	assert.equal(parseTime('2100-12-31T23:59:59'), MAX_TIME);
	for (const invalid of ['', 'invalid', '2024-13-01T12:00', '2024-02-30T12:00', '1899-12-31T23:59', '2101-01-01T00:00', '2024-04-08T18:21Z']) {
		assert.equal(parseTime(invalid), null);
	}
});

test('solar terms run through a UTC year at 15° steps of the Sun’s apparent longitude', () => {
	for (const year of [1900, 2026, 2100]) {
		const terms = solarTerms(year);
		assert.equal(terms.length, 24);
		assert.deepEqual(terms.map((term) => term.longitude).sort((a, b) => a - b), Array.from({ length: 24 }, (_, index) => index * 15));
		assert.equal(terms[0].longitude, 285);
		assert.equal(terms[23].longitude, 270);
		assert.equal(new Date(terms[0].time).getUTCMonth(), 0);
		assert.equal(new Date(terms[23].time).getUTCMonth(), 11);
		for (let index = 0; index < terms.length; index++) {
			const { time } = terms[index];
			assert.equal(new Date(time).getUTCFullYear(), year);
			if (index > 0) {
				const gap = (time - terms[index - 1].time) / DAY_MS;
				assert.ok(gap > 14 && gap < 16, `${year} gap ${gap}`);
			}
			// Earth sits in the ecliptic plane, so every mark lands on the drawn plane.
			assert.ok(Math.abs(earthPosition(new Date(time))[1]) < 0.01);
		}
	}
	const terms = solarTerms(2026);
	const day = (longitude: number) => new Date(terms.find((term) => term.longitude === longitude)!.time).toISOString().slice(0, 10);
	assert.equal(day(0), '2026-03-20');
	assert.equal(day(90), '2026-06-21');
	assert.equal(day(180), '2026-09-23');
	assert.equal(day(270), '2026-12-21');
});
