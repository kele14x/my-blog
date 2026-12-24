import { CubeTexture, SRGBColorSpace } from 'three';
import catalog from './bright-stars.json' with { type: 'json' };
import { starDirection, type Point3 } from './solar-system.ts';

export function starCubePosition(direction: Point3) {
	// Three.js mirrors X when sampling a non-render-target cube background.
	const x = -direction[0], y = direction[1], z = direction[2];
	const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
	let face: number, u: number, v: number;
	if (ax >= ay && ax >= az) {
		face = x > 0 ? 0 : 1;
		u = (x > 0 ? -z : z) / ax;
		v = -y / ax;
	} else if (ay >= az) {
		face = y > 0 ? 2 : 3;
		u = x / ay;
		v = (y > 0 ? z : -z) / ay;
	} else {
		face = z > 0 ? 4 : 5;
		u = (z > 0 ? x : -x) / az;
		v = -y / az;
	}
	return { face, u, v };
}

export function starfieldTexture() {
	const size = 1024;
	const images = Array.from({ length: 6 }, () => {
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = size;
		const context = canvas.getContext('2d')!;
		context.fillStyle = '#10121d';
		context.fillRect(0, 0, size, size);
		return { canvas, context };
	});
	for (const [, ra, dec, magnitude] of catalog.stars) {
		const { face, u, v } = starCubePosition(starDirection(ra, dec));
		const prominence = Math.min(1, Math.max(0, (5.5 - magnitude) / 7));
		const brightness = 70 + Math.floor(prominence * 84);
		const radius = 0.35 + prominence * 0.95;
		const { context } = images[face];
		context.fillStyle = `rgb(${brightness} ${brightness + 6} ${brightness + 14})`;
		context.beginPath();
		context.arc((u + 1) / 2 * size, (v + 1) / 2 * size, radius, 0, Math.PI * 2);
		context.fill();
	}
	const texture = new CubeTexture(images.map(({ canvas }) => canvas));
	texture.colorSpace = SRGBColorSpace;
	texture.needsUpdate = true;
	return texture;
}
