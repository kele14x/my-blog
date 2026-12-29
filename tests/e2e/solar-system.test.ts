import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { PerspectiveCamera, Spherical, Vector3 } from 'three';
import { solarState, starDirection } from '../../src/lib/solar-system';
import { starCubePositions } from '../../src/lib/starfield';
import starCatalog from '../../src/lib/bright-stars.json' with { type: 'json' };

const route = '/projects/orbital-observatory/';
test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: 'reduce' }); });
const date = new Date('2024-04-08T18:21:00Z');
const colors = { sun: [255, 212, 155], earth: [179, 224, 233], moon: [226, 221, 235], x: [255, 146, 126], y: [155, 221, 156], z: [174, 185, 255] };

async function colorPixels(image: Buffer, color: number[], background?: Buffer) {
	const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const backdrop = background ? await sharp(background).ensureAlpha().raw().toBuffer() : undefined;
	let count = 0;
	let left = info.width;
	let right = -1;
	let top = info.height;
	let bottom = -1;
	for (let index = 0; index < data.length; index += 4) {
		if (backdrop && [0, 1, 2].every((channel) => data[index + channel] === backdrop[index + channel])) continue;
		// Linear texture filtering blends the one-pixel outline at subpixel positions.
		if (color.some((value, channel) => Math.abs(data[index + channel] - value) > 12)) continue;
		count++;
		const x = index / 4 % info.width;
		const y = Math.floor(index / 4 / info.width);
		left = Math.min(left, x);
		right = Math.max(right, x);
		top = Math.min(top, y);
		bottom = Math.max(bottom, y);
	}
	return { count, x: left, y: top, width: count ? right - left + 1 : 0, height: count ? bottom - top + 1 : 0 };
}

async function changedPixels(before: Buffer, after: Buffer) {
	const first = await sharp(before).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const second = await sharp(after).ensureAlpha().raw().toBuffer();
	const changed: string[] = [];
	for (let index = 0; index < first.data.length; index += 4) {
		if ([0, 1, 2].every((channel) => first.data[index + channel] === second[index + channel])) continue;
		changed.push(`${index / 4 % first.info.width},${Math.floor(index / 4 / first.info.width)}`);
	}
	return changed;
}

function initialCamera(view: 'system' | 'earth', bounds: { width: number; height: number }) {
	const origin = view === 'earth' ? new Vector3(...solarState(date).earth) : new Vector3();
	const camera = new PerspectiveCamera(42, bounds.width / bounds.height, 0.1, 1500);
	const distance = (view === 'earth' ? 12 : 62) / Math.min(camera.aspect / 1.5, 1);
	camera.position.copy(origin).add(new Vector3(0.7, 0.65, 1).normalize().multiplyScalar(distance));
	camera.lookAt(origin);
	camera.updateMatrixWorld();
	return { camera, origin };
}

function labelPosition(camera: PerspectiveCamera, position: Vector3, bounds: { width: number; height: number }) {
	const point = position.clone().project(camera);
	return { x: (point.x + 1) / 2 * bounds.width, y: (1 - point.y) / 2 * bounds.height };
}

type TextureDraw = { text: string; width: number; height: number; font: string };
type InstrumentedWindow = Window & typeof globalThis & { labelTextureDraws: TextureDraw[] };
type FrameWindow = Window & typeof globalThis & { observatoryFrames: number[] };
type SkyWindow = Window & typeof globalThis & {
	skyFaces: { face: number; width: number; height: number; stars: number; brightest: number; edgeBrightness: number[]; points: { x: number; y: number; radius: number }[] }[];
	skyDisposed: boolean;
};
type SurfaceWindow = Window & typeof globalThis & {
	surfaceUploads: { source: string; width: number; height: number }[];
	surfaceDisposals: number;
};

for (const width of [1280, 320, 390]) {
	test(`fullscreen fits the scene and shows the simulated UTC time at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		const failures: string[] = [];
		page.on('pageerror', (failure) => failures.push(failure.message));
		await page.goto(route);
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		const input = page.getByLabel('Date & time (UTC)');
		await input.fill(date.toISOString().slice(0, 19));
		await input.press('Tab');
		if (width === 390) {
			await page.getByRole('button', { name: 'Settings', exact: true }).click();
			await page.getByRole('radio', { name: '中文', exact: true }).click();
			await page.keyboard.press('Escape');
		}
		const enter = width === 390 ? '全屏' : 'Fullscreen';
		const earth = width === 390 ? '地月视图' : 'Earth & Moon';
		const viewport = page.locator('.viewport');
		const canvas = viewport.locator('canvas');
		const time = viewport.locator('[data-fullscreen-time]');
		await expect(time).toBeHidden();
		const originalBounds = (await viewport.boundingBox())!;
		await page.getByRole('button', { name: earth, exact: true }).click();
		await page.getByRole('button', { name: enter, exact: true }).click();
		await expect.poll(() => viewport.evaluate((node) => document.fullscreenElement === node)).toBe(true);
		await expect(time).toBeVisible();
		await expect(time).toHaveText('2024-04-08 18:21:00 UTC');
		await expect(time).toHaveAttribute('datetime', date.toISOString());
		await expect(viewport.getByRole('button')).toHaveCount(0);
		await expect(viewport.locator('button:visible')).toHaveCount(0);
		await expect(viewport.locator('.view-buttons')).toBeHidden();
		await expect(viewport.locator('.scene-actions')).toBeHidden();
		await expect(canvas).toBeFocused();
		await expect.poll(async () => (await viewport.boundingBox())!.height).toBe(844);
		const bounds = (await viewport.boundingBox())!;
		expect(bounds).toEqual({ x: 0, y: 0, width, height: 844 });
		expect(await canvas.boundingBox()).toEqual(bounds);
		for (const selector of ['.scene-toolbar', '.scene-bottom', '[data-fullscreen-time]']) {
			const control = (await viewport.locator(selector).boundingBox())!;
			expect(control.x).toBeGreaterThanOrEqual(0);
			expect(control.y).toBeGreaterThanOrEqual(0);
			expect(control.x + control.width).toBeLessThanOrEqual(width);
			expect(control.y + control.height).toBeLessThanOrEqual(844);
		}
		await expect(viewport.locator('[data-view="earth"]')).toHaveAttribute('aria-pressed', 'true');
		await page.keyboard.press('Home');
		const before = await canvas.screenshot();
		await page.keyboard.press('+');
		expect((await canvas.screenshot()).equals(before)).toBe(false);
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('-');
		await page.keyboard.press('Home');
		await page.mouse.move(0, 0);
		await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(true);
		await viewport.screenshot({ path: `test-results/solar-fullscreen-${width}.png` });
		await page.keyboard.press('Escape');
		await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
		await expect(time).toBeHidden();
		await expect(page.getByRole('button', { name: enter, exact: true })).toHaveAttribute('aria-pressed', 'false');
		await expect.poll(async () => (await viewport.boundingBox())!.height).toBe(originalBounds.height);
		await expect(input).toHaveValue('2024-04-08T18:21');
		await expect(page.getByRole('button', { name: earth, exact: true })).toHaveAttribute('aria-pressed', 'true');
		await page.getByRole('button', { name: enter, exact: true }).click();
		await expect(time).toBeVisible();
		await page.keyboard.press('Escape');
		await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
		await expect(time).toBeHidden();
		await expect(page.getByRole('button', { name: enter, exact: true })).toHaveAttribute('aria-pressed', 'false');
		expect(failures).toEqual([]);
	});
}

test('fullscreen time follows real time and accelerated playback', async ({ page }) => {
	await page.goto(route);
	const time = page.locator('[data-fullscreen-time]');
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
	await expect(time).toBeVisible();
	const initial = Date.parse((await time.getAttribute('datetime'))!);
	await expect.poll(async () => Date.parse((await time.getAttribute('datetime'))!)).toBeGreaterThan(initial + 500);
	await page.keyboard.press('Escape');
	const input = page.getByLabel('Date & time (UTC)');
	await input.fill(date.toISOString().slice(0, 19));
	await input.press('Tab');
	for (let step = 0; step < 2; step++) await page.getByRole('button', { name: 'Quick forward', exact: true }).click();
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
	await expect(time).toBeVisible();
	const accelerated = Date.parse((await time.getAttribute('datetime'))!);
	await expect.poll(async () => Date.parse((await time.getAttribute('datetime'))!)).toBeGreaterThan(accelerated + 3_600_000);
	await page.keyboard.press('Escape');
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	const paused = await time.getAttribute('datetime');
	await page.getByRole('button', { name: 'Fullscreen', exact: true }).click();
	await expect(time).toHaveAttribute('datetime', paused!);
	await page.keyboard.press('Home');
	await expect(time).toHaveAttribute('datetime', paused!);
	await page.keyboard.press('Escape');
});

test('fullscreen handles unavailable browsers and denied requests', async ({ page }) => {
	await page.addInitScript(() => {
		const original = HTMLElement.prototype.requestFullscreen;
		let attempts = 0;
		HTMLElement.prototype.requestFullscreen = function (options) {
			if (++attempts === 1) return Promise.reject(new DOMException('Denied', 'NotAllowedError'));
			return original.call(this, options);
		};
	});
	const failures: string[] = [];
	page.on('pageerror', (failure) => failures.push(failure.message));
	await page.goto(route);
	const button = page.getByRole('button', { name: 'Fullscreen', exact: true });
	await button.click();
	await expect(page.locator('[data-fullscreen-error]')).toBeVisible();
	await expect(button).toHaveAttribute('aria-pressed', 'false');
	await expect(page.locator('[data-fullscreen-time]')).toBeHidden();
	await button.click();
	await expect(page.locator('[data-fullscreen-time]')).toBeVisible();
	await expect(page.locator('[data-fullscreen-error]')).toBeHidden();
	await page.keyboard.press('Escape');
	expect(failures).toEqual([]);
	await page.addInitScript(() => Object.defineProperty(document, 'fullscreenEnabled', { value: false }));
	await page.reload();
	await expect(button).toHaveCount(0);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	expect(failures).toEqual([]);
});

for (const width of [1280, 390]) {
	test(`detailed local surface maps load while paused and render close up at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 900 });
		await page.addInitScript(() => {
			const target = window as SurfaceWindow;
			target.surfaceUploads = [];
			target.surfaceDisposals = 0;
			const textures = new Set<WebGLTexture>();
			const upload = WebGL2RenderingContext.prototype.texSubImage2D;
			WebGL2RenderingContext.prototype.texSubImage2D = function (...args: unknown[]) {
				const image = args[args.length - 1];
				if (image instanceof HTMLImageElement && image.src.includes('/images/orbital-observatory/')) {
					textures.add(this.getParameter(this.TEXTURE_BINDING_2D));
					target.surfaceUploads.push({ source: image.src, width: image.naturalWidth, height: image.naturalHeight });
				}
				Reflect.apply(upload, this, args);
			};
			const dispose = WebGL2RenderingContext.prototype.deleteTexture;
			WebGL2RenderingContext.prototype.deleteTexture = function (texture) {
				if (texture && textures.delete(texture)) target.surfaceDisposals++;
				dispose.call(this, texture);
			};
		});
		let release!: () => void;
		const hold = new Promise<void>((resolve) => { release = resolve; });
		const requests: string[] = [];
		await page.route('**/images/orbital-observatory/*.webp', async (request) => {
			requests.push(request.request().url());
			await hold;
			await request.continue();
		});
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(route, { waitUntil: 'domcontentloaded' });
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		await page.locator('#solar-time').fill('2024-03-25T07:00');
		await page.locator('#solar-time').dispatchEvent('change');
		await expect(page.locator('[data-pause]')).toHaveAttribute('aria-pressed', 'true');
		await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { display: none !important; }' });
		for (const selector of ['[data-orbits]', '[data-axis]', '[data-equator]', '[data-coordinates]']) {
			await page.locator(selector).uncheck();
		}
		const canvas = page.locator('solar-observatory canvas');
		await canvas.focus();
		for (let index = 0; index < 18; index++) await page.keyboard.press('+');
		const before = await canvas.screenshot();
		await expect.poll(() => requests.length).toBe(3);
		release();
		await expect.poll(() => page.evaluate(() => (window as SurfaceWindow).surfaceUploads.some(({ source }) => source.endsWith('/sun.webp')))).toBe(true);
		await page.mouse.move(0, 0);
		const sun = await canvas.screenshot({ path: `test-results/solar-surfaces-${width}-sun.png` });
		expect(sun.equals(before)).toBe(false);
		await page.getByRole('button', { name: 'Earth & Moon', exact: true }).click();
		await expect.poll(() => page.evaluate(() => (window as SurfaceWindow).surfaceUploads.length)).toBe(3);
		const uploads = await page.evaluate(() => (window as SurfaceWindow).surfaceUploads);
		expect(uploads.map(({ source }) => new URL(source).pathname).sort()).toEqual(['earth', 'moon', 'sun'].map((body) => `/images/orbital-observatory/${body}.webp`));
		for (const upload of uploads) expect([upload.width, upload.height]).toEqual([2048, 1024]);
		await canvas.focus();
		for (let index = 0; index < 20; index++) await page.keyboard.press('+');
		await page.mouse.move(0, 0);
		await canvas.screenshot({ path: `test-results/solar-surfaces-${width}-earth-moon.png` });
		const credit = page.locator('.texture-credit');
		await expect(credit.getByRole('link', { name: 'Solar System Scope', exact: true })).toHaveAttribute('href', 'https://www.solarsystemscope.com/textures/');
		await expect(credit.getByRole('link', { name: 'CC BY 4.0', exact: true })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');
		expect(requests).toHaveLength(3);
		expect(errors).toEqual([]);
		await page.locator('solar-observatory').evaluate((element) => element.remove());
		expect(await page.evaluate(() => (window as SurfaceWindow).surfaceDisposals)).toBe(3);
	});
}

for (const width of [1280, 390]) {
	test(`a dim catalog skybox renders real star positions and stays distant in both views at ${width}px`, async ({ page }) => {
		await page.addInitScript(() => {
			const target = window as SkyWindow;
			target.skyFaces = [];
			target.skyDisposed = false;
			const points = new WeakMap<HTMLCanvasElement, { x: number; y: number; radius: number }[]>();
			const arc = CanvasRenderingContext2D.prototype.arc;
			CanvasRenderingContext2D.prototype.arc = function (x, y, radius, start, end, anticlockwise) {
				if (this.canvas.width === 1024 && this.canvas.height === 1024) {
					if (!points.has(this.canvas)) points.set(this.canvas, []);
					points.get(this.canvas)!.push({ x, y, radius });
				}
				return arc.call(this, x, y, radius, start, end, anticlockwise);
			};
			let sky: WebGLTexture | null = null;
			const upload = WebGL2RenderingContext.prototype.texSubImage2D;
			WebGL2RenderingContext.prototype.texSubImage2D = function (...args: unknown[]) {
				const face = Number(args[0]);
				const image = args[args.length - 1];
				if (face >= this.TEXTURE_CUBE_MAP_POSITIVE_X && face <= this.TEXTURE_CUBE_MAP_NEGATIVE_Z && image instanceof HTMLCanvasElement && image.width === 1024 && image.height === 1024) {
					sky = this.getParameter(this.TEXTURE_BINDING_CUBE_MAP);
					const pixels = image.getContext('2d')!.getImageData(0, 0, image.width, image.height).data;
					let stars = 0, brightest = 0;
					for (let index = 0; index < pixels.length; index += 4) {
						if (pixels[index] !== 16 || pixels[index + 1] !== 18 || pixels[index + 2] !== 29) stars++;
						brightest = Math.max(brightest, pixels[index], pixels[index + 1], pixels[index + 2]);
					}
					const drawn = points.get(image)!;
					const edgeBrightness = drawn.filter(({ x, y }) => x < 0 || x > 1024 || y < 0 || y > 1024).map(({ x, y }) => {
						const column = Math.max(0, Math.min(1023, Math.floor(x)));
						const row = Math.max(0, Math.min(1023, Math.floor(y)));
						return pixels[(row * 1024 + column) * 4 + 2];
					});
					target.skyFaces.push({ face, width: image.width, height: image.height, stars, brightest, edgeBrightness, points: drawn });
				}
				return Reflect.apply(upload, this, args);
			};
			const dispose = WebGL2RenderingContext.prototype.deleteTexture;
			WebGL2RenderingContext.prototype.deleteTexture = function (texture) {
				if (texture && texture === sky) target.skyDisposed = true;
				return dispose.call(this, texture);
			};
		});
		await page.setViewportSize({ width, height: 844 });
		await page.goto(route);
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		await expect.poll(() => page.evaluate(() => (window as SkyWindow).skyFaces.length)).toBe(6);
		const faces = await page.evaluate(() => (window as SkyWindow).skyFaces);
		expect(faces.map(({ face }) => face).sort()).toEqual([34069, 34070, 34071, 34072, 34073, 34074]);
		const edgeBrightness = faces.flatMap((face) => face.edgeBrightness);
		expect(edgeBrightness).toHaveLength(2);
		for (const brightness of edgeBrightness) expect(brightness).toBeGreaterThan(29);
		const projected = starCatalog.stars.flatMap(([, ra, dec, magnitude]) => starCubePositions(starDirection(ra, dec), 0.35 + Math.min(1, Math.max(0, (5.5 - magnitude) / 7)) * 0.95, 1024));
		expect(projected.length).toBe(starCatalog.stars.length + 2);
		expect(faces.reduce((sum, face) => sum + face.points.length, 0)).toBe(projected.length);
		for (const face of faces) {
			const expected = projected.filter((star) => star.face === face.face - 34069);
			expect(face.points).toHaveLength(expected.length);
			for (const [index, star] of expected.entries()) {
				expect(face.points[index].x).toBeCloseTo((star.u + 1) * 512, 8);
				expect(face.points[index].y).toBeCloseTo((star.v + 1) * 512, 8);
				expect(face.points[index].radius).toBeCloseTo(star.radius, 8);
			}
		}
		await expect(page.getByRole('link', { name: 'HYG v4.0 · David Nash', exact: true })).toBeVisible();
		for (const face of faces) {
			expect(face.width).toBe(1024);
			expect(face.height).toBe(1024);
			expect(face.stars).toBeGreaterThan(500);
			expect(face.stars).toBeLessThan(1024 * 1024 * 0.01);
			expect(face.brightest).toBeGreaterThan(100);
			expect(face.brightest).toBeLessThanOrEqual(168);
		}
		const input = page.getByLabel('Date & time (UTC)');
		await input.fill(date.toISOString().slice(0, 19));
		await input.press('Tab');
		await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { visibility: hidden !important; }' });
		for (const name of ['Orbit paths', 'Rotation axis', 'Equator', 'Ecliptic axes']) await page.getByRole('checkbox', { name, exact: true }).uncheck();
		const canvas = page.getByRole('img');
		const bounds = (await canvas.boundingBox())!;
		const crop = { left: 12, top: 110, width: Math.floor(bounds.width) - 24, height: 90 };
		for (const view of ['System view', 'Earth & Moon']) {
			await page.getByRole('button', { name: view, exact: true }).click();
			await page.mouse.move(0, 0);
			const before = await sharp(await canvas.screenshot({ path: `test-results/solar-skybox-${width}-${view === 'System view' ? 'system' : 'earth'}-before.png`, scale: 'css' })).extract(crop).removeAlpha().raw().toBuffer();
			expect(before.some((value) => value > 29)).toBe(true);
			await canvas.focus();
			for (let step = 0; step < 4; step++) await page.keyboard.press('+');
			const zoomed = await sharp(await canvas.screenshot({ path: `test-results/solar-skybox-${width}-${view === 'System view' ? 'system' : 'earth'}-zoomed.png`, scale: 'css' })).extract(crop).removeAlpha().raw().toBuffer();
			expect(zoomed.equals(before)).toBe(true);
			for (let step = 0; step < 8; step++) await page.keyboard.press('ArrowRight');
			const rotated = await sharp(await canvas.screenshot({ scale: 'css' })).extract(crop).removeAlpha().raw().toBuffer();
			expect(rotated.equals(before)).toBe(false);
			await page.getByRole('button', { name: 'Reset view', exact: true }).click();
			await page.mouse.move(0, 0);
			await page.locator('.viewport').screenshot({ path: `test-results/solar-skybox-${width}-${view === 'System view' ? 'system' : 'earth'}.png` });
		}
		expect(await page.evaluate(() => (window as SkyWindow).skyFaces.length)).toBe(6);
		await page.locator('solar-observatory').evaluate((element) => element.remove());
		expect(await page.evaluate(() => (window as SkyWindow).skyDisposed)).toBe(true);
	});
}

test.describe('adaptive render loop', () => {
	test.beforeEach(async ({ page }) => {
		await page.addInitScript(() => {
			const target = window as FrameWindow;
			target.observatoryFrames = [];
			const clear = WebGL2RenderingContext.prototype.clear;
			WebGL2RenderingContext.prototype.clear = function (mask) {
				if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest('solar-observatory')) target.observatoryFrames.push(performance.now());
				return clear.call(this, mask);
			};
		});
	});

	test('frame cadence, readouts, pause, visibility and disposal stay independent', async ({ page }) => {
		await page.clock.install({ time: date });
		await page.clock.pauseAt(date);
		await page.goto(route);
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		await page.clock.runFor(100);
		const activity = await page.evaluateHandle(() => {
			const counts = { readouts: 0 };
			new MutationObserver(() => { counts.readouts++; }).observe(document.querySelector('[data-sun-distance]')!, { childList: true });
			(window as FrameWindow).observatoryFrames = [];
			return counts;
		});
		await page.clock.runFor(1000);
		const frames = await page.evaluate(() => (window as FrameWindow).observatoryFrames.length);
		expect(frames).toBe(1);
		expect(await activity.evaluate((counts) => counts.readouts)).toBe(1);
		await page.clock.runFor(100);
		await page.evaluate(() => { (window as FrameWindow).observatoryFrames = []; });
		await page.locator('canvas').press('ArrowRight');
		await page.clock.runFor(100);
		expect(await page.evaluate(() => (window as FrameWindow).observatoryFrames.length)).toBe(1);

		await page.getByRole('button', { name: 'Pause', exact: true }).click();
		await page.clock.runFor(100);
		const frozen = await page.getByLabel('Date & time (UTC)').inputValue();
		await page.evaluate(() => { (window as FrameWindow).observatoryFrames = []; });
		await page.clock.runFor(1000);
		expect(await page.evaluate(() => (window as FrameWindow).observatoryFrames.length)).toBe(0);
		await expect(page.getByLabel('Date & time (UTC)')).toHaveValue(frozen);
		await page.locator('canvas').press('ArrowRight');
		await page.clock.runFor(100);
		expect(await page.evaluate(() => (window as FrameWindow).observatoryFrames.length)).toBe(1);
		await expect(page.getByLabel('Date & time (UTC)')).toHaveValue(frozen);

		await page.getByRole('button', { name: 'Resume', exact: true }).click();
		await page.evaluate(() => { (window as FrameWindow).observatoryFrames = []; });
		await page.clock.runFor(1000);
		const resumedFrames = await page.evaluate(() => (window as FrameWindow).observatoryFrames.length);
		expect(resumedFrames).toBeGreaterThanOrEqual(1);
		expect(resumedFrames).toBeLessThanOrEqual(2);
		await page.getByRole('button', { name: 'Quick forward', exact: true }).click();
		await page.evaluate(() => { (window as FrameWindow).observatoryFrames = []; });
		await activity.evaluate((counts) => { counts.readouts = 0; });
		await page.clock.runFor(1000);
		const acceleratedFrames = await page.evaluate(() => (window as FrameWindow).observatoryFrames.length);
		expect(acceleratedFrames).toBeGreaterThanOrEqual(28);
		expect(acceleratedFrames).toBeLessThanOrEqual(31);
		expect(await activity.evaluate((counts) => counts.readouts)).toBe(1);
		await page.evaluate(() => {
			Object.defineProperty(document, 'hidden', { configurable: true, value: true });
			document.dispatchEvent(new Event('visibilitychange'));
			(window as FrameWindow).observatoryFrames = [];
		});
		await page.clock.runFor(1000);
		expect(await page.evaluate(() => (window as FrameWindow).observatoryFrames.length)).toBe(0);
		await page.evaluate(() => {
			Reflect.deleteProperty(document, 'hidden');
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await page.clock.runFor(1000);
		expect(await page.evaluate(() => (window as FrameWindow).observatoryFrames.length)).toBeGreaterThanOrEqual(28);

		await page.locator('[data-pause]').click();
		await page.clock.runFor(1100);
		await page.evaluate(() => { (window as FrameWindow).observatoryFrames = []; });
		await activity.evaluate((counts) => { counts.readouts = 0; });
		await page.clock.runFor(3000);
		expect(await page.evaluate(() => (window as FrameWindow).observatoryFrames.length)).toBe(3);
		expect(await activity.evaluate((counts) => counts.readouts)).toBe(3);
		for (let step = 0; step < 2; step++) await page.getByRole('button', { name: 'Quick forward', exact: true }).click();
		await page.evaluate(() => { (window as FrameWindow).observatoryFrames = []; });
		await activity.evaluate((counts) => { counts.readouts = 0; });
		await page.clock.runFor(1000);
		const daySpeedFrames = await page.evaluate(() => (window as FrameWindow).observatoryFrames.length);
		expect(daySpeedFrames).toBeGreaterThanOrEqual(28);
		expect(daySpeedFrames).toBeLessThanOrEqual(31);
		expect(await activity.evaluate((counts) => counts.readouts)).toBe(1);

		await page.getByLabel('Date & time (UTC)').fill('2100-12-31T23:59:58');
		await page.getByLabel('Date & time (UTC)').press('Tab');
		await page.getByRole('button', { name: 'Quick forward', exact: true }).click();
		await page.clock.runFor(100);
		await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
		await expect(page.getByLabel('Date & time (UTC)')).toHaveValue('2100-12-31T23:59:59');
		await expect(page.locator('[data-rate]')).toHaveText('1d/s');
		await expect(page.getByRole('button', { name: 'Quick forward', exact: true })).toHaveAttribute('aria-pressed', 'false');
		await page.getByRole('button', { name: 'Back to now', exact: true }).click();
		await page.clock.runFor(100);
		await page.evaluate(() => {
			document.querySelector('solar-observatory')!.remove();
			(window as FrameWindow).observatoryFrames = [];
		});
		await page.clock.runFor(1000);
		expect(await page.evaluate(() => (window as FrameWindow).observatoryFrames.length)).toBe(0);
	});

	for (const view of ['System view', 'Earth & Moon']) {
		test(`real time renders at 1 Hz and accelerated motion near 30 FPS in ${view}`, async ({ page }) => {
			await page.goto(route);
			await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
			await page.getByRole('button', { name: view, exact: true }).click();
			await page.locator('canvas').scrollIntoViewIfNeeded();
			await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { visibility: hidden !important; }' });
			for (const [index, speed] of ['1', '86400'].entries()) {
				if (index) for (let step = 0; step < 2; step++) await page.getByRole('button', { name: 'Quick forward', exact: true }).click();
				const before = await page.locator('canvas').screenshot();
				const fps = await page.evaluate((duration) => new Promise<number>((resolve) => {
					const start = performance.now();
					(window as FrameWindow).observatoryFrames = [];
					setTimeout(() => resolve((window as FrameWindow).observatoryFrames.length * 1000 / (performance.now() - start)), duration);
				}), speed === '1' ? 2000 : 1500);
				if (speed === '1') {
					expect(fps).toBeGreaterThanOrEqual(0.4);
					expect(fps).toBeLessThanOrEqual(2);
				} else {
					expect(fps).toBeGreaterThan(15);
					expect(fps).toBeLessThanOrEqual(33);
					expect((await page.locator('canvas').screenshot()).equals(before)).toBe(false);
				}
				console.log(`${view} at ${speed}×: ${fps.toFixed(1)} FPS`);
			}
		});
	}
});

test('the Projects list opens a live, rendered observatory', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto('/');
	await expect(page.getByRole('link', { name: 'Orbital Observatory', exact: true })).toHaveAttribute('href', route);
	await page.goto('/projects/');
	await page.getByRole('link', { name: 'Orbital Observatory', exact: true }).click();
	await expect(page).toHaveURL(route);
	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/projects\/orbital-observatory\/$/);
	await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', /\/projects\/orbital-observatory\/$/);
	await expect(page.getByRole('heading', { level: 1, name: 'Orbital Observatory', exact: true })).toBeVisible();
	await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
	await expect(page).toHaveTitle(/^Orbital Observatory \|/);
	await expect(page.locator('meta[property="og:title"]')).toHaveAttribute('content', /^Orbital Observatory \|/);
	await expect(page.locator('main .eyebrow, main .edition, main .intro, main .page-heading')).toHaveCount(0);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'live');
	await expect(page.locator('[data-sun-distance]')).toHaveText(/^0\.9\d{3}|1\.0\d{3}$/);
	const time = await page.locator('#solar-time').inputValue();
	expect(Math.abs(Date.parse(`${time}Z`) - Date.now())).toBeLessThan(10_000);
	const canvas = page.getByRole('img', { name: 'Interactive 3D Sun, Earth and Moon' });
	await expect(canvas).toBeVisible();
	// Viewport-fixed finishing layers shift when controls scroll the canvas.
	await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { visibility: hidden !important; }' });
	await expect(page.getByRole('checkbox', { name: 'Body labels', exact: true })).not.toBeChecked();
	const before = await canvas.screenshot();
	await canvas.focus();
	await page.keyboard.press('ArrowRight');
	expect((await canvas.screenshot()).equals(before)).toBe(false);
	const bounds = (await canvas.boundingBox())!;
	const rotated = await canvas.screenshot();
	await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
	await page.mouse.down();
	await page.mouse.move(bounds.x + bounds.width / 2 + 80, bounds.y + bounds.height / 2 + 30, { steps: 8 });
	await page.mouse.up();
	expect((await canvas.screenshot()).equals(rotated)).toBe(false);
	await page.getByRole('button', { name: 'Earth & Moon', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Earth & Moon', exact: true })).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByRole('checkbox', { name: 'Body labels', exact: true })).not.toBeChecked();
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await page.getByRole('checkbox', { name: 'Body labels', exact: true }).check();
	const withLabels = await canvas.screenshot();
	await page.getByRole('checkbox', { name: 'Body labels' }).uncheck();
	expect((await canvas.screenshot()).equals(withLabels)).toBe(false);
	await page.getByRole('checkbox', { name: 'Body labels' }).check();
	expect((await canvas.screenshot()).equals(withLabels)).toBe(true);
	await expect(page.locator('.body-labels, .ecliptic-labels, [data-body], [data-coordinate-axis]')).toHaveCount(0);
	await page.getByRole('checkbox', { name: 'Orbit paths' }).uncheck();
	await page.getByRole('button', { name: 'Reset view' }).click();
	await page.screenshot({ path: 'test-results/solar-desktop.png', fullPage: true });
	expect(errors).toEqual([]);
});

for (const width of [1280, 320, 390]) {
	test(`transparent scene bars overlay an interactive full-height canvas at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await page.goto(route);
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		const input = page.getByLabel('Date & time (UTC)');
		await input.fill(date.toISOString().slice(0, 19));
		await input.press('Tab');
		await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { visibility: hidden !important; }' });
		const viewport = page.getByRole('region', { name: 'Orbital observatory', exact: true });
		const canvas = viewport.getByRole('img');
		await viewport.scrollIntoViewIfNeeded();
		const bounds = (await canvas.boundingBox())!;
		const viewportBounds = (await viewport.boundingBox())!;
		expect(Math.abs(bounds.x - viewportBounds.x - 2)).toBeLessThan(1);
		expect(Math.abs(bounds.y - viewportBounds.y - 2)).toBeLessThan(1);
		expect(Math.abs(bounds.width - viewportBounds.width + 4)).toBeLessThan(1);
		expect(Math.abs(bounds.height - viewportBounds.height + 4)).toBeLessThan(1);
		const centralHeight = Math.min(500, Math.max(340, width * 0.48));
		const bars = viewport.locator('.scene-toolbar, .scene-bottom');
		let barHeight = 0;
		for (const bar of await bars.all()) {
			await expect(bar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
			await expect(bar).toHaveCSS('border-top-width', '0px');
			await expect(bar).toHaveCSS('border-bottom-width', '0px');
			const barBounds = (await bar.boundingBox())!;
			barHeight += barBounds.height;
			expect(barBounds.y).toBeGreaterThanOrEqual(bounds.y);
			expect(barBounds.y + barBounds.height).toBeLessThanOrEqual(bounds.y + bounds.height + 1);
		}
		expect(Math.abs(bounds.height - centralHeight - barHeight)).toBeLessThan(1);
		for (const view of ['System view', 'Earth & Moon']) {
			await viewport.getByRole('button', { name: view, exact: true }).click();
			await expect(viewport.getByRole('button', { name: view, exact: true })).toHaveAttribute('aria-pressed', 'true');
			for (const bar of await bars.all()) {
				const barBounds = (await bar.boundingBox())!;
				const point = { x: barBounds.x + 10, y: barBounds.y + barBounds.height / 2 };
				expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, point)).toBe('CANVAS');
				await page.mouse.move(0, 0);
				const before = await canvas.screenshot();
				await page.mouse.move(point.x, point.y);
				await page.mouse.down();
				await page.mouse.move(point.x + 60, point.y, { steps: 6 });
				await page.mouse.up();
				await page.mouse.move(0, 0);
				expect((await canvas.screenshot()).equals(before)).toBe(false);
				await viewport.getByRole('button', { name: 'Reset view', exact: true }).click();
			}
			await page.mouse.move(0, 0);
			await viewport.screenshot({ path: `test-results/solar-transparent-bars-${width}-${view === 'System view' ? 'system' : 'earth'}.png` });
		}
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
	});
}

for (const width of [1280, 390]) {
	test(`body labels default off in both views and keep per-view choices at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await page.goto(route);
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		const input = page.getByLabel('Date & time (UTC)');
		await input.fill(date.toISOString().slice(0, 19));
		await input.press('Tab');
		const labels = page.getByRole('checkbox', { name: 'Body labels', exact: true });
		const system = page.getByRole('button', { name: 'System view', exact: true });
		const earth = page.getByRole('button', { name: 'Earth & Moon', exact: true });
		const canvas = page.getByRole('img');
		await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { visibility: hidden !important; }' });
		await expect(labels).not.toBeChecked();
		await earth.click();
		await expect(labels).not.toBeChecked();
		await page.mouse.move(0, 0);
		const earthWithoutLabels = await canvas.screenshot({ scale: 'css' });
		await labels.check();
		await expect(labels).toBeChecked();
		expect((await colorPixels(await canvas.screenshot({ scale: 'css' }), colors.moon, earthWithoutLabels)).count).toBeGreaterThan(10);
		await system.click();
		await expect(labels).not.toBeChecked();
		await page.mouse.move(0, 0);
		const withoutLabels = await canvas.screenshot({ scale: 'css' });
		await labels.check();
		expect((await colorPixels(await canvas.screenshot({ scale: 'css' }), colors.sun, withoutLabels)).count).toBeGreaterThan(20);
		await labels.uncheck();
		expect((await canvas.screenshot({ scale: 'css' })).equals(withoutLabels)).toBe(true);
		await labels.check();
		await page.getByRole('button', { name: 'Reset view', exact: true }).click();
		await page.locator('#solar-time').fill('2024-04-09T18:21:00');
		await page.locator('#solar-time').dispatchEvent('change');
		await expect(labels).toBeChecked();
		await earth.click();
		await expect(labels).toBeChecked();
		await labels.uncheck();
		await system.click();
		await expect(labels).toBeChecked();
		await system.click();
		await expect(labels).toBeChecked();
		await earth.click();
		await expect(labels).not.toBeChecked();
		await page.reload();
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		await expect(labels).not.toBeChecked();
		await page.screenshot({ path: `test-results/solar-default-labels-${width}.png`, fullPage: true });
	});
}

for (const { view, width } of (['system', 'earth'] as const).flatMap((view) => [1280, 320, 390].map((width) => ({ view, width })))) {
	test(`ecliptic coordinate directions render and toggle in the ${view} view at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await page.goto(route);
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		const input = page.getByLabel('Date & time (UTC)');
		await input.fill(date.toISOString().slice(0, 19));
		await input.press('Tab');
		if (view === 'earth') await page.getByRole('button', { name: 'Earth & Moon', exact: true }).click();
		const coordinates = page.getByRole('checkbox', { name: 'Ecliptic axes', exact: true });
		await expect(coordinates).toBeChecked();
		await expect(page.locator(`[data-coordinate-origin="${view}"]`)).toBeVisible();
		await expect(page.getByText('+X: vernal equinox · longitude 0°', { exact: true })).toBeVisible();
		await expect(page.getByText('+Y: longitude 90°', { exact: true })).toBeVisible();
		await expect(page.getByText('+Z: ecliptic north', { exact: true })).toBeVisible();
		await expect(page.locator('.body-labels, .ecliptic-labels, [data-coordinate-axis]')).toHaveCount(0);
		const canvas = page.getByRole('img');
		await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { visibility: hidden !important; }' });
		const bounds = (await canvas.boundingBox())!;
		const { camera, origin } = initialCamera(view, bounds);
		const bodyLabels = page.getByRole('checkbox', { name: 'Body labels', exact: true });
		await bodyLabels.uncheck();
		await coordinates.uncheck();
		const withoutAxes = await canvas.screenshot({ scale: 'css' });
		await coordinates.check();
		const image = await canvas.screenshot({ path: `test-results/solar-sprites-${view}-${width}-axes.png`, scale: 'css' });
		for (const [axis, direction] of [['x', new Vector3(1, 0, 0)], ['y', new Vector3(0, 0, -1)], ['z', new Vector3(0, 1, 0)]] as const) {
			for (const sign of [1, -1]) {
				const distance = axis === 'z' ? 17.2 : 29.2;
				if (view === 'system' && axis !== 'z') expect(distance).toBeGreaterThan(new Vector3(...solarState(date).earth).length() + 0.9);
				const position = labelPosition(camera, direction.clone().multiplyScalar(distance * sign * (view === 'earth' ? 0.2 : 1)).add(origin), bounds);
				expect(position.x).toBeGreaterThan(20);
				expect(position.x).toBeLessThan(bounds.width - 20);
				expect(position.y).toBeGreaterThan(12);
				expect(position.y).toBeLessThan(bounds.height - 12);
				const crop = { left: Math.round(position.x) - 20, top: Math.round(position.y) - 12, width: 40, height: 24 };
				const label = `${sign === 1 ? '+' : '−'}${axis.toUpperCase()}`;
				const pixels = await colorPixels(await sharp(image).extract(crop).png().toBuffer(), colors[axis]);
				expect(pixels.count, label).toBeGreaterThan(0);
				// Filtered Sprite text can be clear without many fully opaque pixels.
				const textCrop = { left: crop.left + 10, top: crop.top + 6, width: 20, height: 12 };
				const text = await sharp(image).extract(textCrop).removeAlpha().raw().toBuffer();
				const background = await sharp(withoutAxes).extract(textCrop).removeAlpha().raw().toBuffer();
				let contrastingPixels = 0;
				for (let index = 0; index < text.length; index += 3) {
					if ([0, 1, 2].some((channel) => text[index + channel] - background[index + channel] > 48)) contrastingPixels++;
				}
				expect(contrastingPixels, `${label} text contrast`).toBeGreaterThan(20);
			}
		}
		await bodyLabels.check();
		const withBodies = await canvas.screenshot();
		await bodyLabels.uncheck();
		const withAxes = await canvas.screenshot();
		expect(withAxes.equals(withBodies)).toBe(false);
		await coordinates.uncheck();
		expect((await canvas.screenshot()).equals(withAxes)).toBe(false);
		await coordinates.check();
		expect((await canvas.screenshot()).equals(withAxes)).toBe(true);
		await canvas.focus();
		await page.keyboard.press('ArrowUp');
		expect((await canvas.screenshot()).equals(withAxes)).toBe(false);
		await page.getByRole('button', { name: 'Reset view', exact: true }).click();
		await page.mouse.move(0, 0);
		const interior = { left: 4, top: 100, width: Math.floor(bounds.width) - 8, height: Math.floor(bounds.height) - 220 };
		const reset = await sharp(await canvas.screenshot()).extract(interior).removeAlpha().raw().toBuffer();
		expect(reset.equals(await sharp(withAxes).extract(interior).removeAlpha().raw().toBuffer())).toBe(true);
		await expect(coordinates).toBeChecked();
		await page.locator('#solar-time').fill('2024-04-09T18:21:00');
		await page.locator('#solar-time').dispatchEvent('change');
		await expect(coordinates).toBeChecked();
		await canvas.screenshot({ path: `test-results/solar-sprites-${view}-${width}.png`, scale: 'css' });
	});
}

for (const view of ['system', 'earth'] as const) {
	test(`Sprite text keeps a readable screen size while zooming in the ${view} view`, async ({ page }) => {
		await page.goto(route);
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		const input = page.getByLabel('Date & time (UTC)');
		await input.fill(date.toISOString().slice(0, 19));
		await input.press('Tab');
		if (view === 'earth') await page.getByRole('button', { name: 'Earth & Moon', exact: true }).click();
		const labels = page.getByRole('checkbox', { name: 'Body labels', exact: true });
		await labels.check();
		const canvas = page.getByRole('img');
		await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { visibility: hidden !important; }' });
		const color = colors[view === 'system' ? 'sun' : 'earth'];
		const labelPixels = async () => {
			await page.mouse.move(0, 0);
			const image = await canvas.screenshot({ scale: 'css' });
			await labels.uncheck();
			const background = await canvas.screenshot({ scale: 'css' });
			await labels.check();
			await canvas.focus();
			return colorPixels(image, color, background);
		};
		const baseline = await labelPixels();
		expect(baseline.count).toBeGreaterThan(20);
		expect(baseline.height).toBeGreaterThanOrEqual(10);
		expect(baseline.height).toBeLessThanOrEqual(25);
		await canvas.focus();
		for (const [key, steps] of [['+', 4], ['-', 8]] as const) {
			for (let index = 0; index < steps; index++) await page.keyboard.press(key);
			const zoomed = await labelPixels();
			expect(zoomed.count).toBeGreaterThan(20);
			expect(Math.abs(zoomed.width - baseline.width)).toBeLessThanOrEqual(3);
			expect(Math.abs(zoomed.height - baseline.height)).toBeLessThanOrEqual(3);
		}
		await page.getByRole('button', { name: 'Reset view', exact: true }).click();
		const reset = await labelPixels();
		expect(reset.count).toBeGreaterThan(20);
		for (const dimension of ['x', 'y', 'width', 'height'] as const) {
			expect(Math.abs(reset[dimension] - baseline[dimension])).toBeLessThanOrEqual(1);
		}
		await canvas.screenshot({ path: `test-results/solar-sprite-zoom-${view}.png`, scale: 'css' });
	});
}

test('the Moon Sprite is depth-occluded by Earth and reappears after rotation', async ({ page }) => {
	await page.goto(route);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	const input = page.getByLabel('Date & time (UTC)');
	await input.fill(date.toISOString().slice(0, 19));
	await input.press('Tab');
	await page.getByRole('button', { name: 'Earth & Moon', exact: true }).click();
	await page.getByRole('checkbox', { name: 'Body labels', exact: true }).check();
	const canvas = page.getByRole('img');
	const bounds = (await canvas.boundingBox())!;
	const { camera, origin } = initialCamera('earth', bounds);
	const spherical = new Spherical().setFromVector3(camera.position.clone().sub(origin));
	const moon = new Vector3(...solarState(date).moon).add(new Vector3(0, 0.88, 0));
	expect((await colorPixels(await canvas.screenshot({ scale: 'css' }), colors.moon)).count).toBeGreaterThan(10);
	await canvas.focus();
	for (let index = 0; index < 8; index++) await page.keyboard.press('ArrowDown');
	spherical.phi += 0.8;
	let occluded = false;
	for (let index = 0; index < 64; index++) {
		await page.keyboard.press('ArrowRight');
		spherical.theta += 0.1;
		camera.position.copy(origin).add(new Vector3().setFromSpherical(spherical));
		camera.lookAt(origin);
		camera.updateMatrixWorld();
		const position = labelPosition(camera, moon, bounds);
		expect(position.x).toBeGreaterThan(20);
		expect(position.x).toBeLessThan(bounds.width - 20);
		expect(position.y).toBeGreaterThan(30);
		expect(position.y).toBeLessThan(bounds.height - 20);
		const pixels = await colorPixels(await canvas.screenshot({ scale: 'css' }), colors.moon);
		if (pixels.count === 0) { occluded = true; break; }
	}
	expect(occluded).toBe(true);
	await canvas.screenshot({ path: 'test-results/solar-sprite-occluded.png', scale: 'css' });
	for (let index = 0; index < 12; index++) await page.keyboard.press('ArrowRight');
	expect((await colorPixels(await canvas.screenshot({ scale: 'css' }), colors.moon)).count).toBeGreaterThan(10);
	await page.getByRole('button', { name: 'Reset view', exact: true }).click();
	expect((await colorPixels(await canvas.screenshot({ scale: 'css' }), colors.moon)).count).toBeGreaterThan(10);
	await page.getByRole('checkbox', { name: 'Body labels', exact: true }).uncheck();
	expect((await colorPixels(await canvas.screenshot({ scale: 'css' }), colors.moon)).count).toBe(0);
	await page.getByRole('checkbox', { name: 'Body labels', exact: true }).check();
	expect((await colorPixels(await canvas.screenshot({ scale: 'css' }), colors.moon)).count).toBeGreaterThan(10);
});

test('Earth’s rotation axis and equator render and toggle independently', async ({ page }) => {
	await page.goto(route);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await page.getByRole('button', { name: 'Earth & Moon', exact: true }).click();
	await page.getByRole('checkbox', { name: 'Orbit paths', exact: true }).uncheck();
	await page.getByRole('checkbox', { name: 'Body labels', exact: true }).uncheck();
	const axis = page.getByRole('checkbox', { name: 'Rotation axis', exact: true });
	const equator = page.getByRole('checkbox', { name: 'Equator', exact: true });
	await expect(axis).toBeChecked();
	await expect(equator).toBeChecked();
	const canvas = page.getByRole('img');
	const both = await canvas.screenshot();
	await axis.uncheck();
	const equatorOnly = await canvas.screenshot();
	expect(equatorOnly.equals(both)).toBe(false);
	await equator.uncheck();
	const neither = await canvas.screenshot();
	expect(neither.equals(equatorOnly)).toBe(false);
	await axis.check();
	const axisOnly = await canvas.screenshot();
	expect(axisOnly.equals(neither)).toBe(false);
	await equator.check();
	expect((await canvas.screenshot()).equals(both)).toBe(true);
	await page.locator('#solar-time').fill('2024-04-09T18:21:00');
	await page.locator('#solar-time').dispatchEvent('change');
	await page.getByRole('button', { name: 'Reset view', exact: true }).click();
	await expect(axis).toBeChecked();
	await expect(equator).toBeChecked();
	await expect(page.locator('#earth-guides-note')).toContainText('arrow pointing north');
	await expect(page.locator('#earth-guides-note')).toContainText('23.4°');
	await page.screenshot({ path: 'test-results/solar-earth-guides.png', fullPage: true });
});

test('Sprite textures use high resolution and update names only when language changes', async ({ page }) => {
	const terms = ['Start of Spring', 'Vernal Equinox', 'Start of Summer', 'Summer Solstice', 'Start of Autumn', 'Autumnal Equinox', 'Start of Winter', 'Winter Solstice'];
	const chineseTerms = ['立春', '春分', '立夏', '夏至', '立秋', '秋分', '立冬', '冬至'];
	await page.addInitScript(() => {
		const records: TextureDraw[] = [];
		(window as InstrumentedWindow).labelTextureDraws = records;
		const fillText = CanvasRenderingContext2D.prototype.fillText;
		CanvasRenderingContext2D.prototype.fillText = function (...args: Parameters<typeof fillText>) {
			records.push({ text: args[0], width: this.canvas.width, height: this.canvas.height, font: this.font });
			return fillText.apply(this, args);
		};
	});
	await page.goto(route);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await expect.poll(() => page.evaluate(() => (window as InstrumentedWindow).labelTextureDraws.length)).toBe(17);
	const draws = await page.evaluate(() => (window as InstrumentedWindow).labelTextureDraws);
	expect(draws.map(({ text }) => text).sort()).toEqual(['Sun', 'Earth', 'Moon', '+X', '−X', '+Y', '−Y', '+Z', '−Z', ...terms].sort());
	for (const draw of draws) {
		const isTerm = terms.includes(draw.text);
		expect(draw.height).toBe(isTerm ? 88 : 96);
		expect(draw.width).toBeGreaterThanOrEqual(4 * 30);
		expect(draw.font).toBe(isTerm ? '11px monospace' : '13px monospace');
	}
	await page.locator('#solar-time').fill('2024-04-09T18:21:00');
	await page.locator('#solar-time').dispatchEvent('change');
	expect(await page.evaluate(() => (window as InstrumentedWindow).labelTextureDraws.length)).toBe(17);
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('radio', { name: '中文', exact: true }).click();
	await page.keyboard.press('Escape');
	const chinese = await page.evaluate(() => (window as InstrumentedWindow).labelTextureDraws.slice(17));
	expect(chinese.map(({ text }) => text)).toEqual(['太阳', '地球', '月球', ...chineseTerms]);
	for (const draw of chinese) expect(draw.height).toBe(chineseTerms.includes(draw.text) ? 88 : 96);
	await page.locator('#solar-time').fill('2024-04-10T18:21:00');
	await page.locator('#solar-time').dispatchEvent('change');
	expect(await page.evaluate(() => (window as InstrumentedWindow).labelTextureDraws.length)).toBe(28);
	await page.getByRole('button', { name: '地月视图', exact: true }).click();
	await page.getByRole('img').screenshot({ path: 'test-results/solar-sprites-chinese.png', scale: 'css' });
});

test('the rate readout stays stable during live updates', async ({ page }) => {
	await page.goto(route);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	const activity = await page.evaluateHandle(() => {
		const counts = { updates: 0, rateMutations: 0 };
		new MutationObserver(() => { counts.updates++; }).observe(document.querySelector('[data-sun-distance]')!, { childList: true });
		new MutationObserver((records) => { counts.rateMutations += records.length; }).observe(document.querySelector('[data-rate]')!, { childList: true, subtree: true, characterData: true });
		return counts;
	});
	const rate = page.locator('[data-rate]');
	await expect(rate).toHaveText('1×');
	await expect.poll(() => activity.evaluate((counts) => counts.updates)).toBeGreaterThanOrEqual(2);
	expect(await activity.evaluate((counts) => counts.rateMutations)).toBe(0);
	await page.getByRole('button', { name: 'Quick forward', exact: true }).click();
	await expect(rate).toHaveText('1h/s');
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await page.getByRole('button', { name: 'Play', exact: true }).click();
	await page.getByRole('button', { name: 'Settings', exact: true }).click();
	await page.getByRole('radio', { name: '中文', exact: true }).click();
	await page.keyboard.press('Escape');
	await expect(rate).toHaveText('1×');
	await expect(rate).toHaveAttribute('aria-label', '播放速度');
	await expect(page.getByRole('button', { name: '快速倒退', exact: true })).toBeVisible();
	await page.getByRole('button', { name: '快速前进', exact: true }).click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect(rate).toHaveText('1h/s');
	await page.getByRole('button', { name: '回到此刻', exact: true }).click();
	await expect(rate).toHaveText('1×');
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'live');
});

test('UTC time travel, transport playback, pause and returning to now work', async ({ page }) => {
	await page.goto(route);
	const input = page.getByLabel('Date & time (UTC)');
	const rate = page.locator('[data-rate]');
	const pause = page.locator('[data-pause]');
	const rewind = page.getByRole('button', { name: 'Quick reverse', exact: true });
	const forward = page.getByRole('button', { name: 'Quick forward', exact: true });
	await input.fill('2024-04-08T18:21:00');
	await input.press('Tab');
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	await expect(page.locator('[data-phase]')).toHaveText('New Moon');
	await expect(page.locator('[data-illumination]')).toHaveText('0.0%');
	await expect(rate).toHaveText('1×');
	await forward.click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect(rate).toHaveText('1h/s');
	await expect(forward.locator('[data-tier]')).toBeVisible();
	await expect(forward.locator('[data-tier]')).toHaveText('1h/s');
	await expect(forward.locator('[data-icon]')).toBeHidden();
	await expect(forward).toHaveAttribute('aria-pressed', 'true');
	await expect(rewind).toHaveAttribute('aria-pressed', 'false');
	await expect.poll(async () => Date.parse(`${await input.inputValue()}Z`)).toBeGreaterThan(Date.UTC(2024, 3, 8, 18, 21));
	await forward.click();
	await expect(rate).toHaveText('1d/s');
	await forward.click();
	await expect(rate).toHaveText('1d/s');
	await expect(forward).toHaveAttribute('aria-pressed', 'true');
	await pause.click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect(rate).toHaveText('1×');
	await expect(pause).toHaveAccessibleName('Pause');
	await expect(forward.locator('[data-icon]')).toBeVisible();
	await expect(forward.locator('[data-tier]')).toBeHidden();
	await expect(forward).toHaveAttribute('aria-pressed', 'false');
	await rewind.click();
	await expect(rate).toHaveText('−1h/s');
	await expect(rewind.locator('[data-tier]')).toBeVisible();
	await expect(rewind.locator('[data-tier]')).toHaveText('1h/s');
	await expect(rewind).toHaveAttribute('aria-pressed', 'true');
	const reversing = Date.parse(`${await input.inputValue()}Z`);
	await expect.poll(async () => Date.parse(`${await input.inputValue()}Z`)).toBeLessThan(reversing);
	await rewind.click();
	await expect(rate).toHaveText('−1d/s');
	await rewind.click();
	await expect(rate).toHaveText('−1d/s');
	await pause.click();
	await expect(rate).toHaveText('1×');
	await pause.click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	await expect(pause).toHaveAccessibleName('Resume');
	const paused = await input.inputValue();
	await page.getByRole('button', { name: 'Reset view' }).click();
	await expect(input).toHaveValue(paused);
	await pause.click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect(rate).toHaveText('1×');
	await pause.click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	await rewind.click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect(rate).toHaveText('−1h/s');
	await input.fill(paused);
	await input.dispatchEvent('change');
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	await expect(rate).toHaveText('−1h/s');
	await rewind.click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect(rate).toHaveText('−1h/s');
	await forward.click();
	await expect(rate).toHaveText('1h/s');
	await page.getByRole('button', { name: 'Back to now' }).click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'live');
	await expect(rate).toHaveText('1×');
	await expect(rewind).toHaveAttribute('aria-pressed', 'false');
	await expect(forward).toHaveAttribute('aria-pressed', 'false');
});

test('date limits and invalid dates are handled without breaking the viewer', async ({ page }) => {
	await page.goto(route);
	const input = page.getByLabel('Date & time (UTC)');
	await input.fill('1899-12-31T12:00');
	await input.press('Tab');
	await expect(input).toHaveAttribute('aria-invalid', 'true');
	await expect(page.getByRole('alert')).toBeVisible();
	await page.getByRole('button', { name: 'Back to now' }).click();
	await expect(page.getByRole('alert')).toBeHidden();
	await input.fill('1900-01-01T00:00');
	await input.press('Tab');
	await page.getByRole('button', { name: 'Quick reverse', exact: true }).click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	await expect(input).toHaveValue('1900-01-01T00:00');
	await input.fill('2100-12-31T23:59:59');
	await input.press('Tab');
	await page.getByRole('button', { name: 'Quick forward', exact: true }).click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	await expect(input).toHaveValue('2100-12-31T23:59:59');
});

for (const width of [1280, 320, 390]) {
	test(`time controls and illustrated guides stay grouped at ${width}px`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await page.goto(route);
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		const timePanel = page.getByRole('region', { name: 'Time controls', exact: true });
		const legendPanel = page.getByRole('region', { name: 'Layers & guides', exact: true });
		await expect(timePanel.getByRole('heading', { name: 'Time controls', level: 2, exact: true })).toBeVisible();
		await expect(legendPanel.getByRole('heading', { name: 'Layers & guides', level: 2, exact: true })).toBeVisible();
		await expect(timePanel.getByRole('checkbox')).toHaveCount(0);
		await expect(timePanel.getByRole('combobox')).toHaveCount(0);
		await expect(timePanel.getByRole('button')).toHaveCount(4);
		await expect(legendPanel.getByRole('checkbox')).toHaveCount(6);
		await expect(legendPanel.getByRole('combobox')).toHaveCount(0);
		await expect(legendPanel.getByRole('button')).toHaveCount(0);
		const scaleNote = legendPanel.locator('h2 + .scale-note');
		await expect(scaleNote).toHaveJSProperty('tagName', 'P');
		await expect(scaleNote).toContainText('Real positions. A readable scale.');
		await expect(legendPanel.getByRole('heading', { name: 'Real positions. A readable scale.', exact: true })).toHaveCount(0);
		await expect(scaleNote).not.toContainText(/educational view|not an eclipse predictor|specific location on Earth/);
		await expect(scaleNote).toHaveCSS('border-left-width', '0px');
		await expect(scaleNote).toHaveCSS('padding-left', '0px');
		const scaleBounds = (await scaleNote.boundingBox())!;
		const layerBounds = (await legendPanel.locator('.layer-controls').boundingBox())!;
		expect(layerBounds.y).toBeGreaterThanOrEqual(scaleBounds.y + scaleBounds.height);
		const earthGuides = legendPanel.locator('.guide-group').filter({ has: page.locator('[data-axis]') });
		await expect(earthGuides.locator('[data-equator]')).toBeChecked();
		await expect(earthGuides.locator('#earth-guides-note')).toContainText('23.4°');
		const coordinates = legendPanel.locator('.guide-group').filter({ has: page.locator('[data-coordinates]') });
		await expect(coordinates.locator('#ecliptic-note')).toContainText('vernal equinox');
		const dateBounds = (await timePanel.locator('.date-field').boundingBox())!;
		const transportBounds = (await timePanel.locator('.transport').boundingBox())!;
		const earthBounds = (await earthGuides.boundingBox())!;
		const coordinateBounds = (await coordinates.boundingBox())!;
		expect(transportBounds.y).toBeGreaterThanOrEqual(dateBounds.y + dateBounds.height);
		if (width > 600) {
			expect(Math.abs(earthBounds.y - coordinateBounds.y)).toBeLessThan(1);
			expect(coordinateBounds.x).toBeGreaterThanOrEqual(earthBounds.x + earthBounds.width);
		} else {
			expect(coordinateBounds.y).toBeGreaterThanOrEqual(earthBounds.y + earthBounds.height);
		}
		const rewind = (await timePanel.locator('[data-rewind]').boundingBox())!;
		const pause = (await timePanel.locator('[data-pause]').boundingBox())!;
		const forward = (await timePanel.locator('[data-forward]').boundingBox())!;
		const now = (await timePanel.locator('[data-now]').boundingBox())!;
		for (const box of [pause, forward, now]) expect(Math.abs(box.y - rewind.y)).toBeLessThan(1);
		expect(pause.x).toBeGreaterThanOrEqual(rewind.x + rewind.width);
		expect(forward.x).toBeGreaterThanOrEqual(pause.x + pause.width);
		expect(now.x).toBeGreaterThanOrEqual(forward.x + forward.width);
		const timeBounds = (await timePanel.boundingBox())!;
		const legendBounds = (await legendPanel.boundingBox())!;
		expect(legendBounds.y).toBeGreaterThanOrEqual(timeBounds.y + timeBounds.height);
		await timePanel.getByRole('button', { name: 'Pause', exact: true }).click();
		await timePanel.getByRole('button', { name: 'Quick forward', exact: true }).click();
		await expect(timePanel.locator('[data-rate]')).toHaveText('1h/s');
		await timePanel.locator('[data-rewind]').focus();
		for (const selector of ['[data-pause]', '[data-forward]', '[data-now]']) {
			await page.keyboard.press('Tab');
			await expect(timePanel.locator(selector)).toBeFocused();
		}
		await page.keyboard.press('Tab');
		await expect(legendPanel.locator('[data-orbits]')).toBeFocused();
		const before = await timePanel.locator('#solar-time').inputValue();
		const after = new Date(Date.parse(`${before}Z`) + 86_400_000).toISOString().slice(0, 19);
		await timePanel.locator('#solar-time').fill(after);
		await timePanel.locator('#solar-time').dispatchEvent('change');
		expect(Date.parse(`${await timePanel.locator('#solar-time').inputValue()}Z`) - Date.parse(`${before}Z`)).toBe(86_400_000);
		await legendPanel.getByRole('checkbox', { name: 'Ecliptic axes', exact: true }).uncheck();
		await expect(coordinates.locator('#ecliptic-note')).toBeVisible();
		await expect(legendPanel.getByRole('checkbox', { name: 'Body labels', exact: true })).not.toBeChecked();
		const dimensions = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
		expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width);
		await timePanel.screenshot({ path: `test-results/solar-time-controls-${width}.png` });
		await legendPanel.screenshot({ path: `test-results/solar-legend-controls-${width}.png` });
	});
}

for (const width of [320, 390]) {
	test(`the observatory fits a ${width}px screen and supports Chinese and dark mode`, async ({ page }) => {
		await page.setViewportSize({ width, height: 844 });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
		await page.goto(route);
		await page.getByRole('button', { name: 'Settings', exact: true }).click();
		await page.getByRole('radio', { name: '中文', exact: true }).click();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('heading', { level: 1, name: '轨道天文台', exact: true })).toBeVisible();
		await expect(page).toHaveTitle(/^轨道天文台 \|/);
		const timePanel = page.getByRole('region', { name: '时间控制', exact: true });
		const legendPanel = page.getByRole('region', { name: '图例与说明', exact: true });
		await expect(timePanel.getByRole('heading', { name: '时间控制', level: 2, exact: true })).toBeVisible();
		await expect(timePanel.getByRole('button', { name: '快速倒退', exact: true })).toBeVisible();
		await expect(timePanel.getByRole('button', { name: '快速前进', exact: true })).toBeVisible();
		await expect(timePanel.getByRole('button', { name: '回到此刻', exact: true })).toBeVisible();
		await expect(timePanel.getByRole('checkbox')).toHaveCount(0);
		await expect(legendPanel.getByRole('heading', { name: '图例与说明', level: 2, exact: true })).toBeVisible();
		await expect(legendPanel.getByRole('checkbox')).toHaveCount(6);
		await expect(legendPanel.locator('h2 + p.scale-note')).toContainText('真实位置，可读比例。');
		await expect(legendPanel.getByRole('heading', { name: '真实位置，可读比例。', exact: true })).toHaveCount(0);
		await expect(legendPanel.locator('.scale-note')).not.toContainText(/本页面用于科普|不用于|也不代表/);
		await expect(page.locator('[data-rate]')).toHaveText('1×');
		await expect(page.locator('[data-rate]')).toHaveAttribute('aria-label', '播放速度');
		await expect(page.locator('[data-phase]')).not.toHaveText('—');
		await expect(page.getByRole('img')).toHaveAccessibleName('可交互的太阳、地球与月球 3D 视图');
		await page.getByRole('button', { name: '地月视图', exact: true }).click();
		await expect(page.getByRole('button', { name: '地月视图', exact: true })).toHaveAttribute('aria-pressed', 'true');
		const axis = page.getByRole('checkbox', { name: '自转轴', exact: true });
		const equator = page.getByRole('checkbox', { name: '赤道', exact: true });
		await expect(axis).toBeChecked();
		await expect(equator).toBeChecked();
		await axis.uncheck();
		await equator.uncheck();
		await axis.check();
		await equator.check();
		await expect(page.locator('#earth-guides-note [data-ui-lang="zh"]')).toBeVisible();
		const coordinates = page.getByRole('checkbox', { name: '黄道坐标轴', exact: true });
		await expect(coordinates).toBeChecked();
		await expect(page.getByText('+Z：黄道北方向', { exact: true })).toBeVisible();
		await expect(page.locator('[data-coordinate-origin="earth"]')).toBeVisible();
		await page.getByRole('button', { name: '暂停', exact: true }).click();
		await expect(page.locator('.body-labels, .ecliptic-labels, [data-coordinate-axis]')).toHaveCount(0);
		const canvas = page.getByRole('img');
		const withAxes = await canvas.screenshot();
		await coordinates.uncheck();
		expect((await canvas.screenshot()).equals(withAxes)).toBe(false);
		await coordinates.check();
		expect((await canvas.screenshot()).equals(withAxes)).toBe(true);
		const dimensions = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
		expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width);
		await page.screenshot({ path: `test-results/solar-mobile-${width}.png`, fullPage: true });
	});
}

test('astronomical readouts and time controls remain available without WebGL', async ({ page }) => {
	await page.addInitScript(() => {
		const original = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof original>) {
			if (String(args[0]).includes('webgl')) return null;
			return original.apply(this, args);
		} as typeof original;
	});
	await page.goto(route);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'unavailable');
	await expect(page.getByText('3D rendering is unavailable in this browser.', { exact: false })).toBeVisible();
	await expect(page.getByRole('button', { name: 'System view', exact: true })).toBeDisabled();
	await expect(page.getByRole('checkbox', { name: 'Rotation axis', exact: true })).toBeDisabled();
	await expect(page.getByRole('checkbox', { name: 'Equator', exact: true })).toBeDisabled();
	await expect(page.getByRole('checkbox', { name: 'Ecliptic axes', exact: true })).toBeDisabled();
	await expect(page.getByRole('checkbox', { name: 'Solar terms', exact: true })).toBeDisabled();
	await expect(page.locator('.body-labels, .ecliptic-labels, [data-body], [data-coordinate-axis]')).toHaveCount(0);
	await expect(page.getByRole('checkbox', { name: 'Body labels', exact: true })).toBeDisabled();
	await expect(page.locator('[data-moon-distance]')).toHaveText(/[0-9]/);
	await page.locator('#solar-time').fill('2024-04-08T18:21:00');
	await page.locator('#solar-time').dispatchEvent('change');
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
});

test('solar term marks sit on the ecliptic plane and follow the simulated year', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto(route);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { visibility: hidden !important; }' });
	const input = page.locator('#solar-time');
	const terms = page.locator('[data-terms]');
	const canvas = page.locator('solar-observatory canvas');
	const settle = () => page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => resolve(null)); }));
	const marksAt = async (value: string) => {
		await input.fill(value);
		await input.dispatchEvent('change');
		await settle();
		const plain = await canvas.screenshot();
		await terms.check();
		await settle();
		const marked = await canvas.screenshot();
		await terms.uncheck();
		await settle();
		expect((await canvas.screenshot()).equals(plain)).toBe(true);
		return changedPixels(plain, marked);
	};
	await expect(terms).not.toBeChecked();
	const recent = await marksAt('2026-03-20T12:00');
	const early = await marksAt('1900-03-20T12:00');
	expect(recent.length).toBeGreaterThan(0);
	expect(early.length).toBeGreaterThan(0);
	expect(early).not.toEqual(recent);
	expect(errors).toEqual([]);
});
