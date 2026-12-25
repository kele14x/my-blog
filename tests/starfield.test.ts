import assert from 'node:assert/strict';
import test from 'node:test';
import catalog from '../src/lib/bright-stars.json' with { type: 'json' };
import { starDirection, type Point3 } from '../src/lib/solar-system.ts';
import { starCubePosition, starCubePositions } from '../src/lib/starfield.ts';

const obliquity = 23.43928 * Math.PI / 180;

function close(actual: Point3, expected: Point3, tolerance = 1e-7) {
	for (let axis = 0; axis < 3; axis++) assert.ok(Math.abs(actual[axis] - expected[axis]) < tolerance);
}

test('bright-star subset retains catalog provenance and valid J2000 coordinates', () => {
	assert.equal(catalog.license, 'CC BY-SA 4.0');
	assert.equal(catalog.epoch, 'J2000.0');
	assert.deepEqual(catalog.columns, ['hip', 'raHours', 'decDegrees', 'magnitude']);
	assert.ok(catalog.stars.length > 2500 && catalog.stars.length < 4000);
	for (const [hip, ra, dec, magnitude] of catalog.stars) {
		assert.ok(Number.isInteger(hip) && hip >= 0);
		assert.ok(ra >= 0 && ra < 24);
		assert.ok(dec >= -90 && dec <= 90);
		assert.ok(magnitude >= -1.5 && magnitude <= 5.5);
		assert.ok(Math.abs(Math.hypot(...starDirection(ra, dec)) - 1) < 1e-12);
	}
	const sirius = catalog.stars.find(([hip]) => hip === 32349)!;
	assert.ok(Math.abs(sirius[1] - 6.75248) < 0.0001);
	assert.ok(Math.abs(sirius[2] + 16.7161) < 0.0001);
	assert.equal(sirius[3], -1.44);
	const polaris = catalog.stars.find(([hip]) => hip === 11767)!;
	assert.ok(Math.abs(polaris[1] - 2.52975) < 0.0001);
	assert.ok(Math.abs(polaris[2] - 89.2641) < 0.0001);
});

test('equatorial directions align with the scene J2000 ecliptic axes', () => {
	close(starDirection(0, 0), [1, 0, 0]);
	close(starDirection(12, 0), [-1, 0, 0]);
	close(starDirection(6, 0), [0, -Math.sin(obliquity), -Math.cos(obliquity)]);
	close(starDirection(0, 90), [0, Math.cos(obliquity), -Math.sin(obliquity)]);
	close(starDirection(18, 90 - 23.43928), [0, 1, 0]);
	close(starDirection(24, 0), starDirection(0, 0));
	for (const [, raHours, decDegrees] of catalog.stars) {
		const ra = raHours * Math.PI / 12, dec = decDegrees * Math.PI / 180;
		const x = Math.cos(dec) * Math.cos(ra), y = Math.cos(dec) * Math.sin(ra), z = Math.sin(dec);
		close(starDirection(raHours, decDegrees), [x, z * Math.cos(obliquity) - y * Math.sin(obliquity), -y * Math.cos(obliquity) - z * Math.sin(obliquity)]);
	}
});

test('star footprints continue across every cube edge and corner', () => {
	for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
		const corner = starCubePositions([x, y, z], 1, 1024);
		assert.equal(corner.length, 3);
		assert.equal(new Set(corner.map(({ face }) => face)).size, 3);
		for (const { u, v, radius } of corner) {
			assert.equal(Math.abs(u), 1);
			assert.equal(Math.abs(v), 1);
			assert.equal(radius, 1);
		}
		for (const direction of [[0, y, z], [x, 0, z], [x, y, 0]] as Point3[]) {
			assert.equal(starCubePositions(direction, 1, 1024).length, 2);
		}
	}
	assert.equal(starCubePositions([1, 0.999, 0], 1, 1024).length, 2);
	assert.equal(starCubePositions([1, 0.99, 0], 1, 1024).length, 1);
	assert.equal(starCubePositions([1, 0, 0], 1, 1024).length, 1);
	for (const hip of [11060, 61932]) {
		const [, ra, dec, magnitude] = catalog.stars.find(([id]) => id === hip)!;
		const radius = 0.35 + (5.5 - magnitude) / 7 * 0.95;
		const direction = starDirection(ra, dec);
		const positions = starCubePositions(direction, radius, 1024);
		assert.equal(positions.length, 2);
		assert.deepEqual(positions[0], { ...starCubePosition(direction), radius });
		for (const { face, u, v, radius: projected } of positions) {
			const cube = [[1, -v, -u], [-1, -v, u], [u, 1, v], [u, -1, -v], [u, -v, 1], [-u, -v, -1]][face];
			const length = Math.hypot(...cube);
			close([-cube[0] / length, cube[1] / length, cube[2] / length], direction, 1e-12);
			assert.ok(Math.hypot(Math.max(Math.abs(u) - 1, 0), Math.max(Math.abs(v) - 1, 0)) < projected / 512);
		}
	}
});

test('cube faces account for the Three.js X mirror without mirroring the sky', () => {
	const directions: Point3[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
	assert.deepEqual(directions.map((direction) => starCubePosition(direction).face), [1, 0, 2, 3, 4, 5]);
	for (const direction of [...directions, [1, 1, 1] as Point3, [-1, -1, -1] as Point3, ...catalog.stars.map(([, ra, dec]) => starDirection(ra, dec))]) {
		const { face, u, v } = starCubePosition(direction);
		assert.ok(Math.abs(u) <= 1 && Math.abs(v) <= 1);
		const cube = [[1, -v, -u], [-1, -v, u], [u, 1, v], [u, -1, -v], [u, -v, 1], [-u, -v, -1]][face];
		const length = Math.hypot(...cube);
		const scale = Math.hypot(...direction);
		close([-cube[0] / length, cube[1] / length, cube[2] / length], direction.map((value) => value / scale) as Point3, 1e-12);
	}
});
