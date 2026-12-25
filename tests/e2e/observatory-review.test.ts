import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';

const route = '/projects/orbital-observatory/';
const date = '2024-04-08T18:21:00';
const isoDate = `${date}.000Z`;
const layers = ['orbits', 'labels', 'axis', 'equator', 'coordinates'];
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
	if (view === 'system') await page.locator('[data-view="system"]').click();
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

async function fullscreen(page: Page, active: boolean) {
	await page.locator('[data-fullscreen]').click();
	await expect.poll(() => page.locator('.viewport').evaluate((node) => document.fullscreenElement === node)).toBe(active);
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
		await page.locator('#solar-speed').selectOption('86400');
		await language(page, lang);
		const pause = page.locator('[data-pause]');
		const fullPause = page.locator('[data-fullscreen-pause]');
		const time = page.locator('[data-fullscreen-time]');
		await expect(page.locator('[data-fullscreen-controls]')).toBeHidden();
		await fullscreen(page, true);
		await expect(page.locator('[data-fullscreen-controls]')).toBeVisible();
		await expect(time).toHaveAttribute('datetime', isoDate);
		await expect(fullPause).toHaveAccessibleName(lang === 'en' ? 'Resume simulation' : '继续模拟');
		await fullPause.click();
		await expect(fullPause).toHaveAttribute('aria-pressed', 'false');
		await expect(pause).toHaveAttribute('aria-pressed', 'false');
		await expect(pause).toHaveAccessibleName(lang === 'en' ? 'Pause' : '暂停');
		await expect(fullPause).toHaveAccessibleName(lang === 'en' ? 'Pause simulation' : '暂停模拟');
		await expect.poll(async () => Date.parse((await time.getAttribute('datetime'))!)).toBeGreaterThan(Date.parse(isoDate) + 3_600_000);
		await fullPause.click();
		const paused = (await time.getAttribute('datetime'))!;
		await expect(pause).toHaveAttribute('aria-pressed', 'true');
		await expect(pause).toHaveAccessibleName(lang === 'en' ? 'Resume' : '继续');
		await expect(fullPause).toHaveAccessibleName(lang === 'en' ? 'Resume simulation' : '继续模拟');
		await page.locator('solar-observatory canvas').press('ArrowRight');
		await expect(time).toHaveAttribute('datetime', paused);
		await fullscreen(page, false);
		await expect(page.locator('[data-fullscreen-controls]')).toBeHidden();
		await pause.click();
		await expect(fullPause).toHaveAttribute('aria-label', lang === 'en' ? 'Pause simulation' : '暂停模拟');
		await pause.click();
		await expect(fullPause).toHaveAttribute('aria-pressed', 'true');
		const regularPaused = (await time.getAttribute('datetime'))!;
		await fullscreen(page, true);
		await expect(time).toHaveAttribute('datetime', regularPaused);
		await expect(fullPause).toHaveAccessibleName(lang === 'en' ? 'Resume simulation' : '继续模拟');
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
	await page.locator('[data-step="1"]').click();
	await expect(page.locator('#solar-time')).toHaveValue('2024-04-09T18:21');
	await expect(page.locator('[data-moon-distance]')).toHaveText(/[0-9]/);
	await page.locator('#solar-speed').selectOption('86400');
	await page.locator('[data-pause]').click();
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
	await page.locator('#solar-speed').selectOption('86400');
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
	await expect(page.locator('#solar-speed')).toHaveValue('86400');
	await expect(page.locator('#solar-time')).toHaveValue('2024-04-08T18:21');
	await expect(page.locator('[data-fullscreen-time]')).toHaveAttribute('datetime', isoDate);
	await expect(page.locator('[data-pause]')).toHaveAttribute('aria-pressed', 'true');
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'paused');
	for (const layer of layers) {
		await expect(page.locator(`[data-${layer}]`)).not.toBeChecked();
		await expect(page.locator(`[data-${layer}]`)).toBeEnabled();
	}
	await expect.poll(async () => (await pixels(page)).equals(baseline)).toBe(true);
	await page.locator('[data-pause]').click();
	await expect(page.locator('.status')).toHaveAttribute('data-mode', 'simulation');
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
	await expect(page.locator('[data-fullscreen-controls]')).toBeHidden();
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
