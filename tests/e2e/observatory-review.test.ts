import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { Matrix4, Object3D, PerspectiveCamera, Spherical, Vector3 } from 'three';
import { solarState } from '../../src/lib/solar-system';

const route = '/projects/orbital-observatory/';
const date = '2024-04-08T18:21:00';
const isoDate = `${date}.000Z`;
const layers = ['orbits', 'labels', 'axis', 'equator', 'coordinates'];
test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: 'reduce' }); });
type ReviewWindow = Window & typeof globalThis & {
	review: { uploads: string[]; draws: number };
};

async function instrument(page: Page) {
	await page.addInitScript(() => {
		const target = window as ReviewWindow;
		target.review = { uploads: [], draws: 0 };
		const upload = WebGL2RenderingContext.prototype.texSubImage2D;
		WebGL2RenderingContext.prototype.texSubImage2D = function (...args: unknown[]) {
			const image = args.at(-1);
			if (image instanceof HTMLImageElement && image.src.includes('/images/orbital-observatory/')) {
				target.review.uploads.push(new URL(image.src).pathname);
			}
			return Reflect.apply(upload, this, args);
		};
		for (const method of ['drawElements', 'drawArrays'] as const) {
			const draw = WebGL2RenderingContext.prototype[method];
			WebGL2RenderingContext.prototype[method] = function (...args: number[]) {
				if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest('solar-observatory')) target.review.draws++;
				return Reflect.apply(draw, this, args);
			};
		}
	});
}

async function texturesReady(page: Page, bodies = ['earth', 'moon', 'sun']) {
	await expect.poll(() => page.evaluate(() => [...new Set((window as ReviewWindow).review.uploads)].sort()))
		.toEqual(expect.arrayContaining(bodies.map((body) => `/images/orbital-observatory/${body}.webp`)));
}

async function open(page: Page, view = 'system') {
	await instrument(page);
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto(route);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await page.locator('#solar-time').fill(date);
	await page.locator('#solar-time').dispatchEvent('change');
	await expect(page.locator('[data-pause]')).toHaveAttribute('aria-pressed', 'true');
	await page.addStyleTag({ content: '.lofi-grain, .lofi-vignette { display: none !important; }' });
	for (const layer of layers) await page.locator(`[data-${layer}]`).uncheck();
	await page.locator('[data-view="earth"]').click();
	await texturesReady(page);
	if (view !== 'earth') await page.locator(`[data-view="${view}"]`).click();
}

async function pixels(page: Page) {
	await page.mouse.move(0, 0);
	const image = await page.locator('solar-observatory canvas').screenshot({ scale: 'css' });
	const { width, height } = await sharp(image).metadata();
	// Only compare the scene interior: fullscreen changes bars and focus changes the edge.
	return sharp(image).extract({ left: 16, top: 110, width: width! - 32, height: height! - 220 }).removeAlpha().raw().toBuffer();
}

async function language(page: Page, lang: 'en' | 'zh') {
	if (lang === 'zh') {
		await page.getByRole('button', { name: 'Settings', exact: true }).click();
		await page.getByRole('radio', { name: '中文', exact: true }).click();
		await page.keyboard.press('Escape');
	}
	await expect(page.locator('html')).toHaveAttribute('data-site-lang', lang);
}

async function bodyPoint(page: Page, view: 'system' | 'earth' | 'moon', body: 'sun' | 'earth' | 'moon', zoom = 1) {
	const bounds = (await page.locator('solar-observatory canvas').boundingBox())!;
	const state = solarState(new Date(isoDate));
	const target = new Vector3(...(view === 'moon' ? state.moon : view === 'earth' ? state.earth : [0, 0, 0]));
	const camera = new PerspectiveCamera(42, bounds.width / bounds.height, 0.1, 1500);
	const distance = (view === 'moon' ? 2.4 : view === 'earth' ? 12 : 62) / Math.min(camera.aspect / 1.5, 1) * zoom;
	camera.position.copy(target).add(new Vector3(0.7, 0.65, 1).normalize().multiplyScalar(distance));
	camera.lookAt(target);
	camera.updateMatrixWorld();
	const point = new Vector3(...(body === 'sun' ? [0, 0, 0] : state[body])).project(camera);
	return { x: (point.x + 1) / 2 * bounds.width, y: (1 - point.y) / 2 * bounds.height };
}

async function fullscreen(page: Page, active: boolean) {
	if (active) await page.locator('[data-fullscreen]').click();
	else await page.locator('solar-observatory canvas').press('Escape');
	await expect.poll(() => page.locator('.viewport').evaluate((node) => document.fullscreenElement === node)).toBe(active);
}

type MotionWindow = Window & typeof globalThis & { motion: { frames: number[]; matrix: number[] } };

async function cameraPosition(page: Page) {
	const { matrix, time } = await page.evaluate(() => ({ matrix: (window as MotionWindow).motion.matrix, time: document.querySelector<HTMLTimeElement>('[data-fullscreen-time]')!.dateTime }));
	const state = solarState(new Date(time));
	const moon = new Object3D();
	moon.position.set(...state.moon);
	moon.lookAt(new Vector3(...state.earth));
	moon.updateMatrixWorld();
	return new Vector3().setFromMatrixPosition(new Matrix4().fromArray(matrix).multiply(moon.matrixWorld.clone().invert()).invert());
}

async function resetPosition(page: Page, view: 'system' | 'earth' | 'moon', zoom = 1) {
	const bounds = await page.locator('.canvas-host').evaluate((host) => ({ width: host.clientWidth, height: host.clientHeight }));
	const time = (await page.locator('[data-fullscreen-time]').getAttribute('datetime'))!;
	const state = solarState(new Date(time));
	const focus = new Vector3(...(view === 'system' ? [0, 0, 0] : state[view]));
	const distance = Math.min(180, Math.max(view === 'moon' ? 0.8 : 5, (view === 'system' ? 62 : view === 'earth' ? 12 : 2.4) / Math.min(bounds.width / bounds.height / 1.5, 1) * zoom));
	return focus.add(new Vector3(0.7, 0.65, 1).normalize().multiplyScalar(distance));
}

test.describe('smooth camera motion', () => {
	test.beforeEach(async ({ page }) => {
		await page.addInitScript(() => {
			const target = window as MotionWindow;
			target.motion = { frames: [], matrix: [] };
			const locations = new WeakMap<WebGLUniformLocation, string>();
			const getLocation = WebGL2RenderingContext.prototype.getUniformLocation;
			WebGL2RenderingContext.prototype.getUniformLocation = function (program, name) {
				const location = getLocation.call(this, program, name);
				if (location) locations.set(location, name);
				return location;
			};
			let moonBuffer: WebGLBuffer | null = null;
			let matrix: number[] = [];
			const buffer = WebGL2RenderingContext.prototype.bufferData;
			WebGL2RenderingContext.prototype.bufferData = function (...args: unknown[]) {
				const data = args[1];
				if (data instanceof Float32Array && data.length === 9555 && Math.abs(Math.hypot(data[0], data[1], data[2]) - 0.28) < 1e-6) moonBuffer = this.getParameter(this.ARRAY_BUFFER_BINDING);
				return Reflect.apply(buffer, this, args);
			};
			const upload = WebGL2RenderingContext.prototype.uniformMatrix4fv;
			WebGL2RenderingContext.prototype.uniformMatrix4fv = function (location, transpose, values, ...rest) {
				if (location && locations.get(location) === 'modelViewMatrix') matrix = Array.from(values);
				return upload.call(this, location, transpose, values, ...rest);
			};
			const draw = WebGL2RenderingContext.prototype.drawElements;
			WebGL2RenderingContext.prototype.drawElements = function (...args: number[]) {
				for (let index = 0; index < this.getParameter(this.MAX_VERTEX_ATTRIBS); index++) {
					if (moonBuffer && this.getVertexAttrib(index, this.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) === moonBuffer) {
						target.motion.matrix = matrix;
						break;
					}
				}
				return Reflect.apply(draw, this, args);
			};
			const clear = WebGL2RenderingContext.prototype.clear;
			WebGL2RenderingContext.prototype.clear = function (mask) {
				if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest('solar-observatory')) target.motion.frames.push(performance.now());
				return clear.call(this, mask);
			};
		});
	});

	async function start(page: Page, view = 'system') {
		await page.clock.install({ time: isoDate });
		await open(page, view);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
		await page.clock.runFor(100);
		await page.evaluate(() => { (window as MotionWindow).motion.frames = []; });
	}

	for (const width of [1280, 390]) {
		test(`view changes have intermediate frames, retarget and become idle at ${width}px`, async ({ page }) => {
			await start(page);
			await page.setViewportSize({ width, height: 900 });
			const host = page.locator('.canvas-host');
			const before = await cameraPosition(page);
			await page.locator('[data-view="earth"]').click();
			await expect(host).toHaveAttribute('data-camera-motion', 'moving');
			await page.clock.runFor(100);
			const middle = await cameraPosition(page);
			expect(middle.distanceTo(before)).toBeGreaterThan(0.1);
			expect(middle.distanceTo(await resetPosition(page, 'earth'))).toBeGreaterThan(0.1);
			await page.locator('[data-view="moon"]').click();
			await page.clock.runFor(100);
			await page.setViewportSize({ width: width === 1280 ? 1000 : 320, height: 900 });
			await expect.poll(() => page.locator('solar-observatory canvas').evaluate((canvas: HTMLCanvasElement) => canvas.width / Math.min(devicePixelRatio, 2) - canvas.clientWidth)).toBe(0);
			await page.clock.runFor(400);
			await expect(host).toHaveAttribute('data-camera-motion', 'idle');
			expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'moon'))).toBeLessThan(0.001);
			await page.locator('[data-view="system"]').click();
			await page.clock.runFor(500);
			expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'system'))).toBeLessThan(0.001);
			const frames = await page.evaluate(() => (window as MotionWindow).motion.frames);
			expect(frames.length).toBeGreaterThan(20);
			expect(frames.length).toBeLessThanOrEqual(35);
			await page.evaluate(() => { (window as MotionWindow).motion.frames = []; });
			await page.clock.runFor(1000);
			expect(await page.evaluate(() => (window as MotionWindow).motion.frames.length)).toBe(0);
			await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
		});
	}

	test('keyboard and wheel zoom apply immediately and respect limits', async ({ page }) => {
		await start(page, 'earth');
		const canvas = page.locator('solar-observatory canvas');
		const host = page.locator('.canvas-host');
		await canvas.press('+');
		await page.clock.runFor(50);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth', 0.9))).toBeLessThan(0.001);
		await canvas.press('+');
		await canvas.press('+');
		await page.clock.runFor(50);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth', 0.9 ** 3))).toBeLessThan(0.001);
		await canvas.hover();
		await page.mouse.wheel(0, -100);
		await page.clock.runFor(50);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth', 0.9 ** 3 * 0.95))).toBeLessThan(0.001);
		await page.mouse.wheel(0, -100);
		await page.clock.runFor(50);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth', 0.9 ** 3 * 0.95 ** 2))).toBeLessThan(0.001);
		await expect(host).toHaveAttribute('data-camera-motion', 'idle');
		for (let step = 0; step < 30; step++) await canvas.press('+');
		await page.clock.runFor(250);
		const focus = new Vector3(...solarState(new Date(isoDate)).earth);
		expect((await cameraPosition(page)).distanceTo(focus)).toBeCloseTo(5, 3);
		await canvas.press('Home');
		await page.clock.runFor(500);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth'))).toBeLessThan(0.001);
	});

	test('camera motion returns to 1 Hz and keeps accelerated readouts at 1 Hz', async ({ page }) => {
		await start(page);
		await page.locator('[data-pause]').click();
		await page.clock.runFor(100);
		const activity = await page.evaluateHandle(() => {
			const counts = { readouts: 0 };
			new MutationObserver(() => { counts.readouts++; }).observe(document.querySelector('[data-sun-distance]')!, { childList: true });
			return counts;
		});
		await page.locator('[data-view="earth"]').click();
		await page.evaluate(() => { (window as MotionWindow).motion.frames = []; });
		await page.clock.runFor(1000);
		const movingFrames = await page.evaluate(() => (window as MotionWindow).motion.frames.length);
		expect(movingFrames).toBeGreaterThan(10);
		expect(movingFrames).toBeLessThanOrEqual(17);
		expect(await activity.evaluate((counts) => counts.readouts)).toBe(1);
		await page.evaluate(() => { (window as MotionWindow).motion.frames = []; });
		await page.clock.runFor(1000);
		expect(await page.evaluate(() => (window as MotionWindow).motion.frames.length)).toBe(1);
		for (let step = 0; step < 2; step++) await page.locator('[data-forward]').click();
		await page.locator('[data-view="moon"]').click();
		await activity.evaluate((counts) => { counts.readouts = 0; });
		await page.evaluate(() => { (window as MotionWindow).motion.frames = []; });
		await page.clock.runFor(1000);
		const accelerated = await page.evaluate(() => (window as MotionWindow).motion.frames.length);
		expect(accelerated).toBeGreaterThanOrEqual(28);
		expect(accelerated).toBeLessThanOrEqual(31);
		expect(await activity.evaluate((counts) => counts.readouts)).toBe(1);
		await page.locator('[data-pause]').click();
		await page.clock.runFor(100);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'moon'))).toBeLessThan(0.001);
	});

	test('touch pinch zoom follows the gesture directly', async ({ page }) => {
		await start(page, 'earth');
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator('[data-view="earth"]').click();
		await page.clock.runFor(500);
		const canvas = page.locator('solar-observatory canvas');
		await canvas.scrollIntoViewIfNeeded();
		const bounds = (await canvas.boundingBox())!;
		const session = await page.context().newCDPSession(page);
		const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
		const touches = (distance: number) => [{ x: center.x - distance / 2, y: center.y, id: 1 }, { x: center.x + distance / 2, y: center.y, id: 2 }];
		await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touches(100) });
		await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touches(140) });
		await page.clock.runFor(50);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth', 1 / 1.4))).toBeLessThan(0.001);
		await expect(page.locator('.canvas-host')).toHaveAttribute('data-camera-motion', 'idle');
		await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touches(160) });
		await page.clock.runFor(50);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth', 1 / 1.6))).toBeLessThan(0.001);
		await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect(page.locator('[data-view="earth"]')).toHaveAttribute('aria-pressed', 'true');
		await session.detach();
	});

	test('a one-finger scroll does not interrupt an animated view change', async ({ page }) => {
		await start(page);
		const host = page.locator('.canvas-host');
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator('canvas').scrollIntoViewIfNeeded();
		const bounds = (await page.locator('solar-observatory canvas').boundingBox())!;
		const x = bounds.x + bounds.width / 2;
		const y = bounds.y + bounds.height / 2;
		const session = await page.context().newCDPSession(page);
		await page.locator('[data-view="moon"]').click();
		await page.clock.runFor(100);
		await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y + 60, id: 1 }] });
		for (let step = 1; step <= 4; step++) await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 60 - 20 * step, id: 1 }] });
		await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await expect(host).toHaveAttribute('data-camera-motion', 'moving');
		await page.clock.runFor(500);
		await expect(host).toHaveAttribute('data-camera-motion', 'idle');
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'moon'))).toBeLessThan(0.001);
		await session.detach();
	});

	test('an interrupted view change still ends centered on the new body', async ({ page }) => {
		await start(page);
		const canvas = page.locator('solar-observatory canvas');
		await canvas.scrollIntoViewIfNeeded();
		const before = await cameraPosition(page);
		const moon = new Vector3(...solarState(new Date(isoDate)).moon);
		await page.locator('[data-view="moon"]').click();
		// Clicking an empty spot mid-flight must complete the re-centering while keeping the camera offset.
		await canvas.click({ position: { x: 12, y: 150 } });
		await expect(page.locator('[data-view="moon"]')).toHaveAttribute('aria-pressed', 'true');
		await canvas.press('ArrowRight');
		await page.clock.runFor(50);
		// The system view orbits the Sun at the origin.
		const offset = new Spherical().setFromVector3(before.clone());
		offset.theta += 0.1;
		expect((await cameraPosition(page)).distanceTo(moon.add(new Vector3().setFromSpherical(offset)))).toBeLessThan(0.001);
		await expect(page.locator('.canvas-host')).toHaveAttribute('data-camera-motion', 'idle');
	});

	test('body picking and button-free fullscreen retain zoom and reset', async ({ page }) => {
		await start(page);
		const canvas = page.locator('solar-observatory canvas');
		await canvas.click({ position: await bodyPoint(page, 'system', 'earth') });
		await expect(page.locator('.canvas-host')).toHaveAttribute('data-camera-motion', 'moving');
		await page.clock.runFor(500);
		await expect(page.locator('[data-view="earth"]')).toHaveAttribute('aria-pressed', 'true');
		await canvas.click({ position: await bodyPoint(page, 'earth', 'moon') });
		await page.clock.runFor(500);
		await expect(page.locator('[data-view="moon"]')).toHaveAttribute('aria-pressed', 'true');
		await fullscreen(page, true);
		await expect(page.locator('.viewport button:visible')).toHaveCount(0);
		await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => node.height / Math.min(devicePixelRatio, 2))).toBe(900);
		await canvas.press('Home');
		await page.clock.runFor(500);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'moon'))).toBeLessThan(0.001);
		await canvas.press('+');
		await page.clock.runFor(50);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'moon', 0.9))).toBeLessThan(0.001);
		await expect(page.locator('.canvas-host')).toHaveAttribute('data-camera-motion', 'idle');
		await canvas.press('Home');
		await page.clock.runFor(500);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'moon'))).toBeLessThan(0.001);
		await fullscreen(page, false);
	});

	test('moving focus, hidden tabs and WebGL recovery preserve camera transitions', async ({ page }) => {
		await start(page);
		const host = page.locator('.canvas-host');
		await page.locator('[data-view="moon"]').click();
		await page.clock.runFor(100);
		await page.locator('#solar-time').fill('2024-04-09T18:21:00');
		await page.locator('#solar-time').dispatchEvent('change');
		await page.clock.runFor(400);
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'moon'))).toBeLessThan(0.001);
		await page.locator('[data-view="earth"]').click();
		await page.clock.runFor(100);
		await page.evaluate(() => {
			Object.defineProperty(document, 'hidden', { configurable: true, value: true });
			document.dispatchEvent(new Event('visibilitychange'));
			(window as MotionWindow).motion.frames = [];
		});
		await page.clock.runFor(1000);
		expect(await page.evaluate(() => (window as MotionWindow).motion.frames.length)).toBe(0);
		await page.evaluate(() => { Reflect.deleteProperty(document, 'hidden'); document.dispatchEvent(new Event('visibilitychange')); });
		await page.clock.runFor(100);
		await expect(host).toHaveAttribute('data-camera-motion', 'idle');
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth'))).toBeLessThan(0.001);
		await page.locator('[data-view="moon"]').click();
		await page.clock.runFor(100);
		const loss = await page.evaluateHandle(() => document.querySelector('canvas')!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!);
		await loss.evaluate((extension) => extension.loseContext());
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'restoring');
		await page.clock.runFor(500);
		await loss.evaluate((extension) => extension.restoreContext());
		await loss.dispose();
		await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
		await page.clock.runFor(100);
		await expect(host).toHaveAttribute('data-camera-motion', 'idle');
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'moon'))).toBeLessThan(0.001);
	});

	test('dragging interrupts motion, reduced motion settles it, and disposal stops frames', async ({ page }) => {
		await start(page);
		const host = page.locator('.canvas-host');
		await page.locator('[data-view="moon"]').click();
		await page.clock.runFor(100);
		const canvas = page.locator('solar-observatory canvas');
		await canvas.scrollIntoViewIfNeeded();
		const bounds = (await canvas.boundingBox())!;
		await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
		await page.mouse.down();
		await page.mouse.move(bounds.x + bounds.width / 2 + 40, bounds.y + bounds.height / 2, { steps: 5 });
		await page.mouse.up();
		await expect(host).toHaveAttribute('data-camera-motion', 'idle');
		await page.locator('[data-view="earth"]').click();
		await page.clock.runFor(100);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await page.clock.runFor(100);
		await expect(host).toHaveAttribute('data-camera-motion', 'idle');
		expect((await cameraPosition(page)).distanceTo(await resetPosition(page, 'earth'))).toBeLessThan(0.001);
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await page.locator('[data-view="moon"]').click();
		await page.clock.runFor(50);
		await page.evaluate(() => {
			document.querySelector('solar-observatory')!.remove();
			(window as MotionWindow).motion.frames = [];
		});
		await page.clock.runFor(1000);
		expect(await page.evaluate(() => (window as MotionWindow).motion.frames.length)).toBe(0);
	});
});

for (const width of [1280, 390]) {
	test(`clicking visible Sun, Earth and Moon selects their views at ${width}px`, async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await open(page);
		await page.setViewportSize({ width, height: 900 });
		await page.locator('[data-view="system"]').click();
		const canvas = page.locator('solar-observatory canvas');
		const baseline = await pixels(page);
		await canvas.press('+');
		expect((await pixels(page)).equals(baseline)).toBe(false);
		await canvas.click({ position: await bodyPoint(page, 'system', 'sun', 0.9) });
		await expect.poll(async () => (await pixels(page)).equals(baseline)).toBe(true);
		await canvas.hover({ position: await bodyPoint(page, 'system', 'earth') });
		await expect(canvas).toHaveCSS('cursor', 'pointer');
		await canvas.click({ position: await bodyPoint(page, 'system', 'earth') });
		await expect(page.locator('[data-view="earth"]')).toHaveAttribute('aria-pressed', 'true');
		await canvas.click({ position: await bodyPoint(page, 'earth', 'moon') });
		await expect(page.getByRole('button', { name: 'Moon view', exact: true })).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('[data-coordinate-origin="moon"]')).toBeVisible();
		await expect(page.locator('[data-coordinate-origin="moon"]')).toContainText('Origin: Moon');
		await expect(page.locator('[data-labels]')).not.toBeChecked();
		await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
		await expect(page.locator('[data-view][aria-pressed="true"]')).toHaveCount(1);
		const bounds = (await canvas.boundingBox())!;
		await canvas.click({ position: { x: bounds.width - 12, y: bounds.height - 150 } });
		await expect(page.locator('[data-view="moon"]')).toHaveAttribute('aria-pressed', 'true');
		await page.locator('.viewport').screenshot({ path: `test-results/moon-view-${width}.png` });
		expect(errors).toEqual([]);
	});
}

test('dragging from a body and right-clicking do not select a view', async ({ page }) => {
	await open(page);
	const canvas = page.locator('solar-observatory canvas');
	await canvas.scrollIntoViewIfNeeded();
	const point = await bodyPoint(page, 'system', 'earth');
	let bounds = (await canvas.boundingBox())!;
	await page.mouse.move(bounds.x + point.x, bounds.y + point.y);
	await page.mouse.down();
	await page.mouse.move(bounds.x + point.x + 30, bounds.y + point.y + 5, { steps: 6 });
	await page.mouse.move(bounds.x + point.x, bounds.y + point.y, { steps: 6 });
	await page.mouse.up();
	await expect(page.locator('[data-view="system"]')).toHaveAttribute('aria-pressed', 'true');
	await page.locator('[data-reset]').click();
	await canvas.click({ position: await bodyPoint(page, 'system', 'earth'), button: 'right' });
	await expect(page.locator('[data-view="system"]')).toHaveAttribute('aria-pressed', 'true');
	bounds = (await canvas.boundingBox())!;
	await canvas.hover({ position: { x: 12, y: 150 } });
	await expect(canvas).toHaveCSS('cursor', 'auto');
});

test('touch taps select the Moon while a two-finger gesture does not', async ({ page }) => {
	await open(page, 'earth');
	await page.setViewportSize({ width: 390, height: 844 });
	await page.locator('[data-view="earth"]').click();
	const canvas = page.locator('solar-observatory canvas');
	await canvas.scrollIntoViewIfNeeded();
	const point = await bodyPoint(page, 'earth', 'moon');
	const bounds = (await canvas.boundingBox())!;
	const session = await page.context().newCDPSession(page);
	const touch = { x: bounds.x + point.x, y: bounds.y + point.y, id: 1 };
	await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
	await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch, { x: touch.x - 40, y: touch.y + 30, id: 2 }] });
	await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await expect(page.locator('[data-view="earth"]')).toHaveAttribute('aria-pressed', 'true');
	await page.locator('[data-reset]').click();
	await canvas.scrollIntoViewIfNeeded();
	const resetBounds = (await canvas.boundingBox())!;
	const resetPoint = await bodyPoint(page, 'earth', 'moon');
	await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: resetBounds.x + resetPoint.x, y: resetBounds.y + resetPoint.y, id: 3 }] });
	await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await expect(page.locator('[data-view="moon"]')).toHaveAttribute('aria-pressed', 'true');
	await session.detach();
});

test.describe('cooperative touch', () => {
	test.use({ hasTouch: true });

	test('vertical swipes scroll, horizontal swipes orbit, two fingers tilt and pinch', async ({ page }) => {
		await open(page);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator('[data-view="system"]').click();
		const canvas = page.locator('solar-observatory canvas');
		const host = page.locator('.canvas-host');
		await expect(canvas).toHaveCSS('touch-action', 'pan-y');
		await expect(page.locator('.touch-hint')).toBeVisible();
		await expect(page.locator('.pointer-hint')).toBeHidden();
		await expect(page.locator('#scene-hint')).toContainText('Swipe sideways to orbit');
		const scrollBefore = await page.evaluate(() => {
			const top = document.querySelector('solar-observatory canvas')!.getBoundingClientRect().top;
			window.scrollTo(0, window.scrollY + top - 8);
			return window.scrollY;
		});
		const bounds = (await canvas.boundingBox())!;
		const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
		const baseline = await pixels(page);
		const session = await page.context().newCDPSession(page);
		const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { id: number; x: number; y: number }[]) =>
			session.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : points });
		const gesture = async (pointsAt: (step: number) => { id: number; x: number; y: number }[], hold: boolean) => {
			await touch('touchStart', pointsAt(0));
			for (let step = 1; step <= 6; step++) await touch('touchMove', pointsAt(step));
			// End without velocity so the page does not keep flinging.
			if (hold) { await page.waitForTimeout(100); await touch('touchMove', pointsAt(6)); }
			await touch('touchEnd', []);
		};

		await gesture((step) => [{ id: 1, x: center.x, y: center.y + 60 - 20 * step }], true);
		expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(scrollBefore + 60);
		await page.evaluate((y) => window.scrollTo(0, y), scrollBefore);
		await expect(host).toHaveAttribute('data-camera-motion', 'idle');
		expect((await pixels(page)).equals(baseline)).toBe(true);

		await gesture((step) => [{ id: 6, x: center.x - 60 + 20 * step, y: center.y }], false);
		expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
		expect((await pixels(page)).equals(baseline)).toBe(false);
		await page.locator('[data-reset]').click();
		expect((await pixels(page)).equals(baseline)).toBe(true);

		await gesture((step) => [{ id: 2, x: center.x - 40 - 10 * step, y: center.y }, { id: 3, x: center.x + 40 - 10 * step, y: center.y }], false);
		expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
		expect((await pixels(page)).equals(baseline)).toBe(false);
		await page.locator('[data-reset]').click();
		expect((await pixels(page)).equals(baseline)).toBe(true);

		await gesture((step) => [{ id: 4, x: center.x - 50 - 10 * step, y: center.y }, { id: 5, x: center.x + 50 + 10 * step, y: center.y }], false);
		expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
		expect((await pixels(page)).equals(baseline)).toBe(false);
		await session.detach();
	});
});

test('Moon view remains centered during time travel and accelerated playback', async ({ page }) => {
	await page.addInitScript(() => {
		const locations = new WeakMap<WebGLUniformLocation, string>();
		const getLocation = WebGL2RenderingContext.prototype.getUniformLocation;
		WebGL2RenderingContext.prototype.getUniformLocation = function (program, name) {
			const location = getLocation.call(this, program, name);
			if (location) locations.set(location, name);
			return location;
		};
		let moonBuffer: WebGLBuffer | null = null;
		let modelView: number[] = [];
		const buffer = WebGL2RenderingContext.prototype.bufferData;
		WebGL2RenderingContext.prototype.bufferData = function (...args: unknown[]) {
			const data = args[1];
			if (data instanceof Float32Array && data.length === 9555 && Math.abs(Math.hypot(data[0], data[1], data[2]) - 0.28) < 1e-6) moonBuffer = this.getParameter(this.ARRAY_BUFFER_BINDING);
			return Reflect.apply(buffer, this, args);
		};
		const upload = WebGL2RenderingContext.prototype.uniformMatrix4fv;
		WebGL2RenderingContext.prototype.uniformMatrix4fv = function (location, transpose, values, ...rest) {
			if (location && locations.get(location) === 'modelViewMatrix') modelView = Array.from(values);
			return upload.call(this, location, transpose, values, ...rest);
		};
		const draw = WebGL2RenderingContext.prototype.drawElements;
		WebGL2RenderingContext.prototype.drawElements = function (...args: number[]) {
			for (let index = 0; index < this.getParameter(this.MAX_VERTEX_ATTRIBS); index++) {
				if (moonBuffer && this.getVertexAttrib(index, this.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING) === moonBuffer) {
					(window as Window & { moonCamera?: number[] }).moonCamera = modelView;
					break;
				}
			}
			return Reflect.apply(draw, this, args);
		};
	});
	await open(page, 'moon');
	const bounds = (await page.locator('solar-observatory canvas').boundingBox())!;
	const offset = new Vector3(0.7, 0.65, 1).normalize().multiplyScalar(2.4 / Math.min(bounds.width / bounds.height / 1.5, 1));
	const cameraOffset = async () => {
		const values = await page.evaluate(() => ({ matrix: (window as Window & { moonCamera?: number[] }).moonCamera, time: document.querySelector<HTMLTimeElement>('[data-fullscreen-time]')!.dateTime }));
		if (!values.matrix) return Infinity;
		const state = solarState(new Date(values.time));
		const moon = new Object3D();
		moon.position.set(...state.moon);
		moon.lookAt(new Vector3(...state.earth));
		moon.updateMatrixWorld();
		const view = new Matrix4().fromArray(values.matrix).multiply(moon.matrixWorld.clone().invert());
		const camera = new Vector3().setFromMatrixPosition(view.invert());
		return camera.sub(moon.position).distanceTo(offset);
	};
	await expect.poll(cameraOffset).toBeLessThan(0.001);
	await page.locator('#solar-time').fill('2024-04-09T18:21:00');
	await page.locator('#solar-time').dispatchEvent('change');
	await expect.poll(cameraOffset).toBeLessThan(0.001);
	for (let step = 0; step < 2; step++) await page.locator('[data-forward]').click();
	await expect.poll(async () => Date.parse((await page.locator('[data-fullscreen-time]').getAttribute('datetime'))!)).toBeGreaterThan(Date.parse(isoDate) + 2 * 86_400_000);
	await page.locator('[data-pause]').click();
	await expect.poll(cameraOffset).toBeLessThan(0.001);
	await expect(page.locator('[data-view="moon"]')).toHaveAttribute('aria-pressed', 'true');
});

for (const lang of ['en', 'zh'] as const) {
	test(`Moon view supports keyboard, fullscreen, layers and remounting in ${lang}`, async ({ page }) => {
		await open(page);
		await language(page, lang);
		await page.getByRole('button', { name: lang === 'en' ? 'Moon view' : '月球视图', exact: true }).press('Enter');
		await expect(page.locator('[data-view="moon"]')).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('[data-coordinate-origin="moon"]')).toContainText(lang === 'en' ? 'Origin: Moon' : '原点：月球');
		await page.locator('[data-labels]').check();
		await page.locator('[data-view="earth"]').click();
		await expect(page.locator('[data-labels]')).not.toBeChecked();
		await page.locator('[data-view="moon"]').click();
		await expect(page.locator('[data-labels]')).toBeChecked();
		await page.locator('[data-labels]').uncheck();
		const baseline = await pixels(page);
		const canvas = page.locator('solar-observatory canvas');
		await canvas.press('ArrowRight');
		await canvas.press('+');
		expect((await pixels(page)).equals(baseline)).toBe(false);
		await canvas.press('Home');
		await expect.poll(async () => (await pixels(page)).equals(baseline)).toBe(true);
		await fullscreen(page, true);
		await canvas.click({ position: await bodyPoint(page, 'moon', 'moon') });
		await expect(page.locator('[data-view="moon"]')).toHaveAttribute('aria-pressed', 'true');
		await fullscreen(page, false);
		await page.locator('solar-observatory').evaluate((element) => {
			const parent = element.parentNode!;
			const next = element.nextSibling;
			element.remove();
			parent.insertBefore(element, next);
		});
		await expect(page.locator('[data-view="moon"]')).toHaveAttribute('aria-pressed', 'true');
		await expect(page.locator('[data-coordinate-origin="moon"]')).toBeVisible();
		await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
	});
}

test('paused rotation and zoom survive native fullscreen and ordinary resizing', async ({ page }) => {
	await open(page);
	const canvas = page.locator('solar-observatory canvas');
	const reset = await pixels(page);
	await canvas.press('ArrowRight');
	await canvas.press('ArrowUp');
	await canvas.press('+');
	const rotated = await pixels(page);
	expect(rotated.equals(reset)).toBe(false);
	const bounds = await canvas.boundingBox();
	await fullscreen(page, true);
	await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
	await fullscreen(page, false);
	await expect.poll(() => canvas.boundingBox()).toEqual(bounds);
	await expect.poll(async () => (await pixels(page)).equals(rotated)).toBe(true);
	await page.setViewportSize({ width: 1000, height: 760 });
	await expect.poll(async () => (await canvas.boundingBox())!.width).not.toBe(bounds!.width);
	await page.setViewportSize({ width: 1280, height: 900 });
	await expect.poll(() => canvas.boundingBox()).toEqual(bounds);
	await expect.poll(async () => (await pixels(page)).equals(rotated)).toBe(true);
	await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
});

for (const lang of ['en', 'zh'] as const) {
	test(`fullscreen playback and regular controls stay synchronized in ${lang}`, async ({ page }) => {
		await open(page);
		await language(page, lang);
		const pause = page.locator('[data-pause]');
		const canvas = page.locator('solar-observatory canvas');
		const time = page.locator('[data-fullscreen-time]');
		await expect(time).toBeHidden();
		for (let step = 0; step < 2; step++) await page.locator('[data-forward]').click();
		await fullscreen(page, true);
		await expect(canvas).toBeFocused();
		await expect(page.locator('.viewport').getByRole('button')).toHaveCount(0);
		await expect(time).toBeVisible();
		await expect.poll(async () => Date.parse((await time.getAttribute('datetime'))!)).toBeGreaterThan(Date.parse(isoDate) + 3_600_000);
		await expect(page.locator('[data-rate]')).toHaveText('1d/s');
		await page.keyboard.press('Space');
		await expect(pause).toHaveAttribute('aria-pressed', 'false');
		await expect(pause).toHaveAccessibleName(lang === 'en' ? 'Pause' : '暂停');
		await expect(page.locator('[data-rate]')).toHaveText('1×');
		await page.keyboard.press('Space');
		const paused = (await time.getAttribute('datetime'))!;
		await expect(pause).toHaveAttribute('aria-pressed', 'true');
		await expect(pause).toHaveAccessibleName(lang === 'en' ? 'Resume' : '继续');
		await page.keyboard.press('ArrowRight');
		await expect(time).toHaveAttribute('datetime', paused);
		await fullscreen(page, false);
		await expect(time).toBeHidden();
		await pause.click();
		await expect(pause).toHaveAttribute('aria-pressed', 'false');
		await pause.click();
		await expect(pause).toHaveAttribute('aria-pressed', 'true');
		const regularPaused = (await time.getAttribute('datetime'))!;
		await fullscreen(page, true);
		await expect(time).toHaveAttribute('datetime', regularPaused);
		await expect(canvas).toBeFocused();
		await fullscreen(page, false);
	});
}

test('Space ignores repeats and modifiers while Home restores the camera baseline', async ({ page }) => {
	await open(page, 'earth');
	const canvas = page.locator('solar-observatory canvas');
	const pause = page.locator('[data-pause]');
	for (const options of [{ repeat: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
		await canvas.dispatchEvent('keydown', { key: ' ', code: 'Space', bubbles: true, ...options });
		await expect(pause).toHaveAttribute('aria-pressed', 'true');
	}
	await canvas.press('Space');
	await expect(pause).toHaveAttribute('aria-pressed', 'false');
	await canvas.dispatchEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true });
	await expect(pause).toHaveAttribute('aria-pressed', 'false');
	await canvas.press('Space');
	await expect(pause).toHaveAttribute('aria-pressed', 'true');
	await page.locator('#solar-time').fill(date);
	await page.locator('#solar-time').dispatchEvent('change');
	const baseline = await pixels(page);
	await canvas.press('ArrowRight');
	await canvas.press('+');
	expect((await pixels(page)).equals(baseline)).toBe(false);
	await canvas.press('Home');
	await expect.poll(async () => (await pixels(page)).equals(baseline)).toBe(true);
	await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
});

test('a real lost WebGL context restores and renders automatically while paused', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await open(page, 'earth');
	const before = await pixels(page);
	const extension = await page.locator('solar-observatory canvas').evaluateHandle((canvas: HTMLCanvasElement) => canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context'));
	expect(await extension.evaluate((value) => value !== null)).toBe(true);
	await extension.evaluate((value) => value!.loseContext());
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'restoring');
	const message = page.locator('[data-restoring]');
	await expect(message).toBeVisible();
	await expect(message).toHaveAttribute('role', 'status');
	await expect(message).toContainText('Astronomical data remains available');
	await expect(page.locator('[data-moon-distance]')).toHaveText(/[0-9]/);
	const draws = await page.evaluate(() => (window as ReviewWindow).review.draws);
	await extension.evaluate((value) => value!.restoreContext());
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await expect(message).toBeHidden();
	await expect.poll(() => page.evaluate(() => (window as ReviewWindow).review.draws)).toBeGreaterThan(draws);
	await expect(page.locator('[data-pause]')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
	await expect.poll(async () => (await pixels(page)).equals(before)).toBe(true);
	expect(errors).toEqual([]);
});

type CleanupWindow = Window & typeof globalThis & {
	cleanupReview: { failed: boolean; allocated: boolean; listeners: { type: string; removed: number }[] };
};

test('post-allocation label failure cleans up renderer and controls without losing fallback data', async ({ page }) => {
	await page.addInitScript(() => {
		const state = { failed: false, allocated: false, listeners: [] as { target: EventTarget; type: string; callback: EventListenerOrEventListenerObject | null; capture: boolean; removed: number }[] };
		(window as CleanupWindow).cleanupReview = state;
		const add = EventTarget.prototype.addEventListener;
		const remove = EventTarget.prototype.removeEventListener;
		EventTarget.prototype.addEventListener = function (type, callback, options) {
			const capture = typeof options === 'boolean' ? options : !!options?.capture;
			if ((this instanceof HTMLCanvasElement && this.closest('solar-observatory') && /^(webglcontextlost|webglcontextrestored|webglcontextcreationerror|pointerdown|pointercancel|wheel|contextmenu)$/.test(type)) || (this === document && type === 'keydown' && capture)) {
				state.listeners.push({ target: this, type, callback, capture, removed: 0 });
			}
			return add.call(this, type, callback, options);
		};
		EventTarget.prototype.removeEventListener = function (type, callback, options) {
			const capture = typeof options === 'boolean' ? options : !!options?.capture;
			for (const entry of state.listeners) {
				if (entry.target === this && entry.type === type && entry.callback === callback && entry.capture === capture) entry.removed++;
			}
			return remove.call(this, type, callback, options);
		};
		const roundRect = CanvasRenderingContext2D.prototype.roundRect;
		CanvasRenderingContext2D.prototype.roundRect = function (...args: Parameters<typeof roundRect>) {
			if (!state.failed && this.canvas.height === 96) {
				state.failed = true;
				state.allocated = state.listeners.some(({ type }) => type === 'webglcontextlost') && state.listeners.some(({ type }) => type === 'pointerdown');
				throw new Error('Injected label startup failure');
			}
			return roundRect.apply(this, args);
		};
	});
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await page.goto(route);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'unavailable');
	const cleanup = () => page.evaluate(() => {
		const { failed, allocated, listeners } = (window as CleanupWindow).cleanupReview;
		return { failed, allocated, listeners: listeners.map(({ type, removed }) => ({ type, removed })) };
	});
	const state = await cleanup();
	expect(state.failed).toBe(true);
	expect(state.allocated).toBe(true);
	expect(state.listeners.map(({ type }) => type).sort()).toEqual(['webglcontextlost', 'webglcontextrestored', 'webglcontextcreationerror', 'pointerdown', 'pointercancel', 'wheel', 'contextmenu', 'keydown'].sort());
	for (const listener of state.listeners) expect(listener.removed, listener.type).toBe(1);
	await expect(page.locator('[data-unavailable]')).toBeVisible();
	await expect(page.locator('solar-observatory canvas')).toBeHidden();
	for (const layer of layers) await expect(page.locator(`[data-${layer}]`)).toBeDisabled();
	await page.locator('#solar-time').fill(date);
	await page.locator('#solar-time').dispatchEvent('change');
	await expect(page.locator('[data-phase]')).toHaveText('New Moon');
	await page.locator('#solar-time').fill('2024-04-09T18:21:00');
	await page.locator('#solar-time').dispatchEvent('change');
	await expect(page.locator('#solar-time')).toHaveValue('2024-04-09T18:21');
	await expect(page.locator('[data-moon-distance]')).toHaveText(/[0-9]/);
	for (let step = 0; step < 2; step++) await page.locator('[data-forward]').click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect.poll(async () => Date.parse((await page.locator('[data-fullscreen-time]').getAttribute('datetime'))!)).toBeGreaterThan(Date.parse('2024-04-09T19:21:00Z'));
	const observatory = await page.locator('solar-observatory').elementHandle();
	await page.locator('solar-observatory').evaluate((element) => element.remove());
	expect(await cleanup()).toEqual(state);
	await page.locator('main').evaluate((main, element) => main.append(element!), observatory);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await expect(page.locator('[data-unavailable]')).toBeHidden();
	await expect(page.locator('solar-observatory canvas')).toBeVisible();
	for (const layer of layers) await expect(page.locator(`[data-${layer}]`)).toBeEnabled();
	await page.locator('[data-view="earth"]').click();
	await expect(page.locator('[data-view="earth"]')).toHaveAttribute('aria-pressed', 'true');
	expect(errors).toEqual([]);
});

test('remove and reappend retains Earth view, speed, paused date and disabled layers', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	await open(page, 'earth');
	for (let step = 0; step < 2; step++) await page.locator('[data-forward]').click();
	// Re-commit the second-precision input: pauses without losing the tier and matches the remount's reparsed time exactly.
	await page.locator('#solar-time').dispatchEvent('change');
	const pausedDate = await page.locator('#solar-time').inputValue();
	// Remounting reparses the second-precision date input, dropping simulated milliseconds.
	const pausedIso = `${(await page.locator('[data-fullscreen-time]').getAttribute('datetime'))!.slice(0, 19)}.000Z`;
	const baseline = await pixels(page);
	await page.locator('solar-observatory').evaluate((element) => {
		const parent = element.parentNode!;
		const next = element.nextSibling;
		element.remove();
		(window as ReviewWindow).review.uploads = [];
		parent.insertBefore(element, next);
	});
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await texturesReady(page, ['earth', 'moon']);
	await expect(page.locator('[data-view="earth"]')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('[data-view="system"]')).toHaveAttribute('aria-pressed', 'false');
	await expect(page.locator('[data-rate]')).toHaveText('1d/s');
	await expect(page.locator('[data-rate]')).toHaveAttribute('data-speed', '86400');
	await expect(page.locator('#solar-time')).toHaveValue(pausedDate);
	await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', pausedIso);
	await expect(page.locator('[data-pause]')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	for (const layer of layers) {
		await expect(page.locator(`[data-${layer}]`)).not.toBeChecked();
		await expect(page.locator(`[data-${layer}]`)).toBeEnabled();
	}
	await expect.poll(async () => (await pixels(page)).equals(baseline)).toBe(true);
	await page.locator('[data-forward]').click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect(page.locator('[data-rate]')).toHaveText('1d/s');
	await page.locator('[data-pause]').click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
	await expect(page.locator('[data-rate]')).toHaveText('1×');
	await page.locator('[data-pause]').click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	expect(errors).toEqual([]);
});

test('remount after removal from fullscreen clears retained fullscreen controls', async ({ page }) => {
	await open(page, 'earth');
	await fullscreen(page, true);
	const observatory = await page.locator('solar-observatory').elementHandle();
	await observatory!.evaluate((element) => element.remove());
	await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
	await page.locator('main').evaluate((main, element) => main.append(element!), observatory);
	await expect(page.locator('solar-observatory')).toHaveAttribute('data-rendering', 'ready');
	await expect(page.locator('[data-fullscreen-time]')).toBeHidden();
	await expect(page.locator('[data-fullscreen]')).toHaveAttribute('aria-pressed', 'false');
	await expect(page.locator('[data-enter-fullscreen]')).toBeVisible();
	await expect(page.locator('[data-exit-fullscreen]')).toBeHidden();
	await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
});

test('light-theme canvas and viewport buttons use a gold keyboard focus outline', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light' });
	await open(page);
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	const canvas = page.locator('solar-observatory canvas');
	await canvas.press('Home');
	await expect(canvas).toBeFocused();
	await expect(canvas).toHaveCSS('outline-color', 'rgb(240, 190, 128)');
	await expect(canvas).toHaveCSS('outline-style', 'solid');
	await expect(canvas).toHaveCSS('outline-width', '2px');
	for (const selector of ['[data-view="earth"]', '[data-reset]', '[data-fullscreen]']) {
		const button = page.locator(selector);
		await button.focus();
		await expect(button).toHaveCSS('outline-color', 'rgb(240, 190, 128)');
		await expect(button).toHaveCSS('outline-width', '3px');
	}
});

type MoonWindow = Window & typeof globalThis & { moonBuffers: { radius: number; center: number[] }[] };

test('the actual Moon GPU position buffer maps the texture center to local positive Z', async ({ page }) => {
	await page.addInitScript(() => {
		(window as MoonWindow).moonBuffers = [];
		const upload = WebGL2RenderingContext.prototype.bufferData;
		WebGL2RenderingContext.prototype.bufferData = function (...args: unknown[]) {
			const data = args[1];
			if (data instanceof Float32Array && data.length === 9555) {
				const index = (24 * 65 + 32) * 3;
				(window as MoonWindow).moonBuffers.push({ radius: Math.hypot(data[0], data[1], data[2]), center: Array.from(data.slice(index, index + 3)) });
			}
			return Reflect.apply(upload, this, args);
		};
	});
	await open(page, 'earth');
	await expect.poll(() => page.evaluate(() => (window as MoonWindow).moonBuffers.filter(({ radius }) => Math.abs(radius - 0.28) < 1e-6).length)).toBe(1);
	const buffers = await page.evaluate(() => (window as MoonWindow).moonBuffers);
	// Normals have the same vertex count but unit radius, so they cannot prove geometry orientation.
	expect(buffers.some(({ radius }) => Math.abs(radius - 1) < 1e-6)).toBe(true);
	const moon = buffers.find(({ radius }) => Math.abs(radius - 0.28) < 1e-6)!;
	for (const [index, coordinate] of [0, 0, 0.28].entries()) expect(moon.center[index]).toBeCloseTo(coordinate, 6);
});

for (const lang of ['en', 'zh'] as const) {
	test(`the phase readout clarifies the geocentric observer in ${lang}`, async ({ page }) => {
		await open(page);
		await language(page, lang);
		const note = lang === 'en' ? 'Geocentric phase; the orbiting camera may show a different hemisphere.' : '月相以地球为观测点；自由旋转的镜头可能看到不同的月面。';
		await expect(page.getByText(note, { exact: true })).toBeVisible();
		await expect(page.locator('[data-phase]')).toHaveText(lang === 'en' ? 'New Moon' : '新月');
		await expect(page.locator('[data-illumination]')).toHaveText('0.0%');
	});
}
