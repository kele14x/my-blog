import { expect, test } from '@playwright/test';

const SETTINGS = '#settings-toggle';

function fontOption(page: import('@playwright/test').Page, font: 'sans' | 'serif') {
	return page.locator(`#site-settings input[name="font"][value="${font}"]`);
}

async function expectFont(page: import('@playwright/test').Page, font: 'sans' | 'serif') {
	await expect(page.locator('html')).toHaveAttribute('data-font', font);
	const family = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
	if (font === 'serif') {
		expect(family).toContain('Georgia');
	} else {
		expect(family).not.toContain('Georgia');
		expect(family).toContain('system-ui');
	}
}

test('defaults to sans with no stored choice', async ({ page }) => {
	await page.goto('/');
	await expectFont(page, 'sans');
	expect(await page.evaluate(() => sessionStorage.getItem('font'))).toBeNull();
});

for (const { path, hasMath } of [
	{ path: '/', hasMath: false },
	{ path: '/blog/fpga-reset-design/', hasMath: true },
]) {
	test(`reading fonts cause no downloads on ${path}`, async ({ page }) => {
		const fontRequests: string[] = [];
		page.on('request', (request) => {
			if (request.resourceType() === 'font') fontRequests.push(request.url());
		});
		await page.goto(path);
		await expectFont(page, 'sans');
		await page.evaluate(() => document.fonts.ready);
		await expect(page.locator('link[rel="preload"][as="font"]')).toHaveCount(0);

		// Only the math article may load KaTeX fonts, independently of the reading font.
		const initialRequests = [...fontRequests];
		const unexpectedRequests = hasMath
			? initialRequests.filter((url) => !/^\/_astro\/KaTeX_[^/]+\.(woff2?|ttf)$/.test(new URL(url).pathname))
			: initialRequests;
		expect(unexpectedRequests).toEqual([]);

		await page.locator(SETTINGS).click();
		for (const font of ['serif', 'sans'] as const) {
			await fontOption(page, font).check();
			await expectFont(page, font);
			await page.evaluate(() => document.fonts.ready);
			expect(fontRequests).toEqual(initialRequests);
		}
	});
}

test('applies and stores serif and sans choices without closing settings', async ({ page }) => {
	await page.goto('/');
	await page.locator(SETTINGS).click();
	await expect(fontOption(page, 'sans')).toBeChecked();

	for (const font of ['serif', 'sans'] as const) {
		await fontOption(page, font).check();
		await expectFont(page, font);
		expect(await page.evaluate(() => sessionStorage.getItem('font'))).toBe(font);
		await expect(page.locator('#site-settings')).toBeVisible();
	}
});

test('Settings fits on mobile and supports keyboard navigation and light dismissal', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 720 });
	await page.goto('/');
	const toggle = page.getByRole('button', { name: 'Settings', exact: true });
	const settings = page.locator('#site-settings');
	const openPopover = page.locator('#site-settings:popover-open');
	await expect(toggle).toHaveAttribute('id', 'settings-toggle');
	await expect(settings).toBeHidden();
	await toggle.focus();
	await page.keyboard.press('Enter');
	await expect(openPopover).toBeInViewport({ ratio: 1 });
	await page.keyboard.press('Tab');
	await expect(settings.getByRole('radio', { name: 'System', exact: true })).toBeFocused();

	for (const { group, choices } of [
		{ group: 'Theme', choices: ['Light', 'Dark', 'System'] },
		{ group: 'Font', choices: ['Sans', 'Serif'] },
		{ group: 'Language', choices: ['English', '中文'] },
	]) {
		const field = settings.getByRole('group', { name: group, exact: true });
		await expect(field.getByRole('radio')).toHaveCount(choices.length);
		for (const name of choices) {
			const radio = field.getByRole('radio', { name, exact: true });
			await expect(radio).toHaveAttribute('type', 'radio');
			const icon = field.locator('label').filter({ has: page.getByRole('radio', { name, exact: true }) }).locator('.option-icon');
			await expect(icon).toBeVisible();
			await expect(icon).toHaveAttribute('aria-hidden', 'true');
		}
	}

	await page.keyboard.press('Escape');
	await expect(settings).toBeHidden();
	await toggle.click();
	await expect(openPopover).toBeVisible();
	await page.locator('footer').click();
	await expect(settings).toBeHidden();
});

test('serif choice survives reloads, navigation and back/forward', async ({ page }) => {
	await page.goto('/');
	await page.locator(SETTINGS).click();
	await fontOption(page, 'serif').check();
	await expectFont(page, 'serif');

	await page.reload();
	await expectFont(page, 'serif');

	await page.getByRole('link', { name: 'Blog', exact: true }).click();
	await expect(page).toHaveURL(/\/blog\/?$/);
	await expectFont(page, 'serif');

	await page.goBack();
	await expect(page).toHaveURL('/');
	await expectFont(page, 'serif');

	await page.goForward();
	await expect(page).toHaveURL(/\/blog\/?$/);
	await expectFont(page, 'serif');
	expect(await page.evaluate(() => sessionStorage.getItem('font'))).toBe('serif');
	await page.locator(SETTINGS).click();
	await expect(fontOption(page, 'serif')).toBeChecked();
});

for (const font of ['serif', 'sans'] as const) {
	test(`restores saved ${font} on navigation before settings initialize`, async ({ page }) => {
		await page.goto('/');
		await page.locator(SETTINGS).click();
		await fontOption(page, 'serif').check();
		if (font === 'sans') await fontOption(page, 'sans').check();
		await expectFont(page, font);
		await page.keyboard.press('Escape');

		// Keep the early font restore, but prevent the deferred settings script from running.
		await page.route(/\/blog\/?$/, async (route) => {
			const response = await route.fetch();
			const body = (await response.text()).replaceAll('<script type="module"', '<script type="text/plain"');
			await route.fulfill({ response, body });
		});
		await page.getByRole('link', { name: 'Blog', exact: true }).click();
		await expect(page).toHaveURL(/\/blog\/?$/);
		await expectFont(page, font);
	});
}

test('choice is session-only; fresh tabs and contexts start with sans', async ({ page, context, browser, baseURL }) => {
	await page.goto('/');
	await page.locator(SETTINGS).click();
	await fontOption(page, 'serif').check();
	await expectFont(page, 'serif');

	const storage = await page.evaluate(() => ({
		font: sessionStorage.getItem('font'),
		local: localStorage.length,
	}));
	expect(storage).toEqual({ font: 'serif', local: 0 });
	expect(await context.cookies()).toEqual([]);

	const freshTab = await context.newPage();
	await freshTab.goto('/');
	await expectFont(freshTab, 'sans');
	expect(await freshTab.evaluate(() => sessionStorage.getItem('font'))).toBeNull();
	await freshTab.close();

	const freshContext = await browser.newContext({ baseURL });
	try {
		const freshPage = await freshContext.newPage();
		await freshPage.goto('/');
		await expectFont(freshPage, 'sans');
		expect(await freshPage.evaluate(() => sessionStorage.getItem('font'))).toBeNull();
	} finally {
		await freshContext.close();
	}
	await expectFont(page, 'serif');
});

test('blocked storage still allows in-page font changes but cannot persist across reloads', async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(window, 'sessionStorage', {
			get() {
				throw new DOMException('Storage blocked', 'SecurityError');
			},
		});
	});
	await page.goto('/');
	await expectFont(page, 'sans');
	await page.locator(SETTINGS).click();
	for (const font of ['serif', 'sans', 'serif'] as const) {
		await fontOption(page, font).check();
		await expectFont(page, font);
	}
	await page.reload();
	await expectFont(page, 'sans');
});

test('invalid stored values are ignored until a valid choice is made', async ({ page }) => {
	await page.addInitScript(() => sessionStorage.setItem('font', 'invalid'));
	await page.goto('/');
	await expectFont(page, 'sans');
	await page.locator(SETTINGS).click();
	await fontOption(page, 'serif').check();
	await expectFont(page, 'serif');
	expect(await page.evaluate(() => sessionStorage.getItem('font'))).toBe('serif');
});

test('font and theme can be selected independently in one visit to settings', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light' });
	await page.goto('/');
	await page.locator(SETTINGS).click();
	await fontOption(page, 'serif').check();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
	await page.locator('#site-settings input[name="theme"][value="dark"]').check();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await expectFont(page, 'serif');
	await page.reload();
	await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
	await expectFont(page, 'serif');
});

test('article code keeps its monospace font while prose switches to serif', async ({ page }) => {
	await page.goto('/blog/8b10b-encoding-en/');
	await page.locator(SETTINGS).click();
	await fontOption(page, 'serif').check();
	await expectFont(page, 'serif');
	const prose = page.locator('.prose p').first();
	expect(await prose.evaluate((el) => getComputedStyle(el).fontFamily)).toContain('Georgia');
	const pre = page.locator('pre.astro-code').first();
	expect(await pre.evaluate((el) => getComputedStyle(el).fontFamily.toLowerCase())).toContain('mono');
});
