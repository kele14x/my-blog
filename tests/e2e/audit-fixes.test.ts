import { expect, test } from '@playwright/test';

test('SystemRDL code blocks are syntax highlighted', async ({ page }) => {
	for (const path of ['/blog/bus-generator/', '/blog/bus-generator-en/']) {
		await page.goto(path);
		const block = page.locator('pre.astro-code[data-language="systemrdl"]');
		await expect(block).toHaveCount(1);
		const colors = await block.locator('span:not(.line-number)').evaluateAll((spans) => {
			const set = new Set<string>();
			for (const span of spans) {
				if (span.textContent?.trim()) set.add(getComputedStyle(span).color);
			}
			return [...set];
		});
		expect(colors.length, `expected multiple token colors on ${path}`).toBeGreaterThanOrEqual(3);
	}
});

test('Bus Generator diagrams have expanded viewBox, captions, and lightbox zoom', async ({ page, request }) => {
	const removedIds = [
		'header-rule',
		'header-kicker',
		'header-page',
		'header-title',
		'header-subtitle',
		'footer-rule',
		'footer-text',
	];
	for (const { path, viewBox } of [
		{ path: '/images/bus-generator/axi4l-datapath.svg', viewBox: 'viewBox="-32 98 1500 805"' },
		{ path: '/images/bus-generator/external-ram-adapter.svg', viewBox: 'viewBox="-32 101 1480 802"' },
	]) {
		const svg = await (await request.get(path)).text();
		expect(svg).toContain(viewBox);
		for (const id of removedIds) {
			expect(svg, `${path} should not contain ${id}`).not.toContain(`data-cell-id="${id}"`);
		}
	}

	await page.goto('/blog/bus-generator/');
	const figures = page.locator('.prose figure.diagram-figure');
	await expect(figures).toHaveCount(2);
	await expect(figures.nth(0).locator('figcaption')).toContainText('图 1：');
	await expect(figures.nth(1).locator('figcaption')).toContainText('图 2：');

	const dialog = page.locator('#image-lightbox');
	await expect(dialog).toBeHidden();
	await figures.nth(0).locator('img').click();
	await expect(dialog).toBeVisible();
	await expect(dialog.locator('.lightbox-caption')).toContainText('图 1：');

	const zoomBtn = dialog.locator('.lightbox-zoom');
	await expect(zoomBtn).toHaveAttribute('aria-pressed', 'false');
	await zoomBtn.click();
	await expect(zoomBtn).toHaveAttribute('aria-pressed', 'true');
	await expect(dialog).toHaveAttribute('data-zoom', 'actual');

	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
});

test('blog posts default to the English shell while localizing article chrome', async ({ page }) => {
	await page.goto('/blog/bus-generator/');
	await expect(page.locator('header .internal-links a')).toHaveText(['Home', 'Projects', 'Blog', 'About'], { useInnerText: true });
	await expect(page.locator('footer')).toContainText('Kele. All rights reserved.', { useInnerText: true });
	await expect(page.locator('#settings-toggle')).toHaveAccessibleName('Settings');
	await expect(page.locator('nav.toc h2')).toHaveText('目录');

	await page.goto('/blog/bus-generator-en/');
	await expect(page.locator('header .internal-links a')).toHaveText(['Home', 'Projects', 'Blog', 'About'], { useInnerText: true });
	await expect(page.locator('footer')).toContainText('Kele. All rights reserved.', { useInnerText: true });
	await expect(page.locator('#settings-toggle')).toHaveAccessibleName('Settings');
	await expect(page.locator('nav.toc h2')).toHaveText('On this page');
});

test('settings language radios navigate between article translations and carry the choice to the blog index', async ({ page }) => {
	await page.goto('/blog/bus-generator-en/');
	const settings = page.locator('#site-settings');
	const root = page.locator('html');
	await page.locator('#settings-toggle').click();
	await settings.getByRole('radio', { name: '中文', exact: true }).click();
	await expect(page).toHaveURL('/blog/bus-generator/');
	await expect(root).toHaveAttribute('lang', 'zh-Hans');
	await expect(root).toHaveAttribute('data-site-lang', 'zh');
	await expect(page.locator('nav.toc h2')).toHaveText('目录');

	await page.locator('header .internal-links').getByRole('link', { name: '博客', exact: true }).click();
	await expect(page).toHaveURL(/\/blog\/?$/);
	await expect(root).toHaveAttribute('data-site-lang', 'zh');

	await page.goto('/blog/bus-generator/');
	await page.getByRole('button', { name: '设置', exact: true }).click();
	await expect(settings.getByRole('radio', { name: '中文', exact: true })).toBeChecked();
	await settings.getByRole('radio', { name: 'English', exact: true }).click();
	await expect(page).toHaveURL('/blog/bus-generator-en/');
	await expect(root).toHaveAttribute('lang', 'en');
	await expect(root).toHaveAttribute('data-site-lang', 'en');
	await expect(page.locator('nav.toc h2')).toHaveText('On this page');
});

test('Bus Generator bash commands fit without desktop horizontal overflow', async ({ page }) => {
	await page.setViewportSize({ width: 1280, height: 900 });
	await page.goto('/blog/bus-generator/');
	const bashBlocks = page.locator('pre.astro-code[data-language="bash"]');
	await expect(bashBlocks).toHaveCount(2);
	for (const block of await bashBlocks.all()) {
		const { scrollWidth, clientWidth } = await block.evaluate((el) => ({
			scrollWidth: el.scrollWidth,
			clientWidth: el.clientWidth,
		}));
		expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1);
	}
});

test('article H1 uses balanced text wrapping', async ({ page }) => {
	await page.goto('/blog/fpga-reset-design/');
	await expect(page.locator('.prose h1')).toHaveCSS('text-wrap', 'balance');
});

test('About page is reachable from navigation and shows GitHub link', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('navigation').getByRole('link', { name: 'About', exact: true }).click();
	await expect(page).toHaveURL(/\/about\/?$/);
	await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('About', { useInnerText: true });
	await expect(page.locator('main a[href="https://github.com/kele14x"]')).toBeVisible();
});

test('Blog index filters posts by topic tag and syncs URL query param', async ({ page }) => {
	await page.goto('/blog/');
	const items = page.locator('main ul > li[data-tags]');
	const total = await items.count();
	expect(total).toBeGreaterThan(4);

	await page.locator('.tag-filter[data-tag="ECC"]').click();
	await expect(page).toHaveURL(/\/blog\/\?tag=ECC$/);
	const eccVisible = await page.locator('main ul > li[data-tags]:visible').count();
	expect(eccVisible).toBe(3);

	await page.reload();
	await expect(page.locator('.tag-filter[data-tag="ECC"]')).toHaveAttribute('aria-pressed', 'true');
	expect(await page.locator('main ul > li[data-tags]:visible').count()).toBe(3);

	await page.locator('.tag-filter[data-tag="Tooling"]').click();
	expect(await page.locator('main ul > li[data-tags]:visible').count()).toBe(1);

	await page.locator('.tag-filter[data-tag=""]').click();
	expect(await page.locator('main ul > li[data-tags]:visible').count()).toBe(total);
});

test('mobile 390px layout: TOC drawer, code scrolling, SVG scaling, and dark mode', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.emulateMedia({ colorScheme: 'dark' });
	await page.goto('/blog/bus-generator/');

	// No page-level horizontal overflow
	const overflow = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth,
	}));
	expect(overflow.scroll).toBeLessThanOrEqual(overflow.client + 1);

	// SVGs scale cleanly inside 390px viewport
	const imgs = page.locator('.prose figure.diagram-figure img');
	await expect(imgs).toHaveCount(2);
	for (const img of await imgs.all()) {
		const box = await img.boundingBox();
		expect(box).not.toBeNull();
		expect(box!.width).toBeLessThanOrEqual(390);
		expect(box!.height).toBeGreaterThan(50);
	}

	// Code blocks fit inside viewport and scroll internally without breaking layout
	for (const pre of await page.locator('pre.astro-code').all()) {
		const rect = await pre.evaluate((el) => {
			const r = el.getBoundingClientRect();
			return { right: r.right, overflowX: getComputedStyle(el).overflowX };
		});
		expect(rect.right).toBeLessThanOrEqual(391);
		expect(rect.overflowX).toBe('auto');
	}

	// Lightbox opens and fits inside 390px viewport
	await imgs.first().click();
	const dialog = page.locator('#image-lightbox');
	await expect(dialog).toBeVisible();
	await expect(dialog).toBeInViewport({ ratio: 1 });
	await page.keyboard.press('Escape');
	await expect(dialog).toBeHidden();

	// Mobile TOC drawer opens inside 390px viewport and closes after clicking a link
	const toggle = page.locator('button.toc-toggle');
	const popup = page.locator('#toc-popup');
	await expect(toggle).toBeVisible();
	await toggle.click();
	await expect(popup).toBeVisible();
	await expect(popup).toBeInViewport({ ratio: 1 });
	await popup.locator('a').first().click();
	await expect(popup).toBeHidden();

	// Check fpga-reset-design at 390px as well
	await page.goto('/blog/fpga-reset-design/');
	const fpgaOverflow = await page.evaluate(() => ({
		scroll: document.documentElement.scrollWidth,
		client: document.documentElement.clientWidth,
	}));
	expect(fpgaOverflow.scroll).toBeLessThanOrEqual(fpgaOverflow.client + 1);
	await expect(page.locator('.prose h1')).toHaveCSS('text-wrap', 'balance');
});
