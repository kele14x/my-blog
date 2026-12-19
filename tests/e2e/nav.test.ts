import { expect, test } from '@playwright/test';

const LINKS = '.internal-links a';

async function navRects(page: import('@playwright/test').Page) {
	return page.locator(LINKS).evaluateAll((links) =>
		links.map((a) => {
			const r = a.getBoundingClientRect();
			return { x: r.x, width: r.width };
		}),
	);
}

for (const font of ['sans', 'serif']) {
	test(`active nav link does not shift the nav bar with ${font} fonts`, async ({ page }) => {
		await page.goto('/');
		if (font === 'serif') await page.locator('#font-toggle').click();
		const home = await navRects(page);

		await page.getByRole('link', { name: 'Blog', exact: true }).click();
		await expect(page.locator('.internal-links a.active')).toHaveText('Blog');
		expect(await navRects(page)).toEqual(home);

		await page.getByRole('link', { name: 'Home', exact: true }).click();
		await expect(page.locator('.internal-links a.active')).toHaveText('Home');
		expect(await navRects(page)).toEqual(home);
	});
}

test('the Projects navigation opens the Bus Generator project page', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 720 });
	await page.goto('/');
	await page.getByRole('navigation').getByRole('link', { name: 'Projects', exact: true }).click();

	await expect(page).toHaveURL(/\/projects\/?$/);
	await expect(page).toHaveTitle('Projects | kele14.com');
	await expect(page.locator('.internal-links a.active')).toHaveText('Projects');
	const main = page.getByRole('main');
	await expect(main.getByRole('heading', { level: 1 })).toHaveText('Projects');
	await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
	await main.getByRole('link', { name: 'Bus Generator', exact: true }).click();

	await expect(page).toHaveURL('/projects/bus-generator/');
	await expect(page).toHaveTitle('Bus Generator | kele14.com');
	await expect(page.locator('.internal-links a.active')).toHaveText('Projects');
	await expect(main.getByRole('heading', { level: 1 })).toHaveText('Bus Generator');
	await expect(main.getByRole('link', { name: 'View Bus Generator on GitHub' })).toHaveAttribute(
		'href',
		'https://github.com/kele14x/bus-generator',
	);
	await expect(main.locator('pre code')).toContainText('uv run bus-generator samples/gpio.rdl');
	// No horizontal overflow. Compare against clientWidth rather than the viewport
	// width: `scrollbar-gutter: stable` may reserve space for a scrollbar.
	const { scrollWidth, clientWidth } = await page.evaluate(() => ({
		scrollWidth: document.documentElement.scrollWidth,
		clientWidth: document.documentElement.clientWidth,
	}));
	expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
});

test('Home has a visible H1, tagline, Projects, and 4 recent posts', async ({ page }) => {
	await page.goto('/');
	await expect(page).toHaveTitle('Home | kele14.com');
	const siteLink = page.getByRole('navigation').getByRole('link', { name: '可乐 Si', exact: true });
	await expect(siteLink).toHaveAttribute('href', '/');
	const icon = siteLink.locator('img');
	await expect(icon).toBeVisible();
	await expect(icon).toHaveJSProperty('naturalWidth', 128);
	const main = page.getByRole('main');
	const heading = main.getByRole('heading', { level: 1 });
	await expect(heading).toHaveText('Hardware, RTL & Coding Notes');
	await expect(heading).toBeVisible();
	await expect(main.locator('.tagline')).toContainText('FPGA/ASIC architecture');
	await expect(main.getByRole('heading', { level: 2 })).toHaveText(['Projects', 'Recent Posts']);
	const blog = main.getByRole('region', { name: 'Recent Posts', exact: true });
	await expect(blog.getByRole('listitem')).toHaveCount(4);
	await expect(blog.getByRole('link', { name: 'All posts →' })).toHaveAttribute('href', '/blog/');
	const projects = main.getByRole('region', { name: 'Projects', exact: true });
	const project = projects.getByRole('listitem').filter({ hasText: 'Bus Generator' });
	await expect(project).toContainText('Verilog AXI4-Lite control and status register');
	await project.getByRole('link', { name: 'Bus Generator', exact: true }).click();
	await expect(page).toHaveURL('/projects/bus-generator/');
});

test('blog posts use their own title followed by the site domain', async ({ page }) => {
	await page.goto('/blog/fec-introduction-en/');
	const heading = page.getByRole('main').getByRole('heading', { level: 1 });
	await expect(page).toHaveTitle(`${(await heading.innerText()).trim()} | kele14.com`);
});

test('the 404 page uses the site title format', async ({ page }) => {
	await page.goto('/404.html');
	await expect(page).toHaveTitle('404 — Page not found | kele14.com');
});

test('the blog index lists both language versions of every post, newest first', async ({ page, request }) => {
	await page.emulateMedia({ colorScheme: 'light' });
	await page.goto('/blog/');
	await expect(page).toHaveTitle('Blog | kele14.com');

	const main = page.getByRole('main');
	await expect(main.getByRole('heading', { level: 1 })).toHaveText('Blog');
	await expect(main.getByRole('heading', { level: 1 })).toBeVisible();

	const posts = main.getByRole('listitem');
	const postCount = await posts.count();
	expect(postCount).toBeGreaterThan(1);

	// One title per language, each in its own language and linking to its own page.
	for (const lang of ['en', 'zh-Hans'] as const) {
		await expect(main.locator(`h2.title[lang="${lang}"]`)).toHaveCount(postCount);
	}
	const first = posts.first();
	await expect(first.locator('h2.title')).toHaveCount(2);
	const links = first.getByRole('link');
	await expect(links.nth(0)).toHaveAttribute('hreflang', 'en');
	await expect(links.nth(1)).toHaveAttribute('hreflang', 'zh-Hans');
	const hrefs = await links.evaluateAll((elements) => elements.map((element) => element.getAttribute('href')!));
	expect(new Set(hrefs).size).toBe(2);
	for (const href of hrefs) expect((await request.get(href)).ok(), href).toBe(true);

	// Each version carries its own description, English first, and it is the
	// same description the post page itself declares.
	const descriptions = first.locator('p.description');
	await expect(descriptions).toHaveCount(2);
	await expect(descriptions.nth(0)).toHaveAttribute('lang', 'en');
	await expect(descriptions.nth(1)).toHaveAttribute('lang', 'zh-Hans');
	for (const [index, href] of hrefs.entries()) {
		const html = await (await request.get(href)).text();
		const declared = await page.evaluate(
			(source) => new DOMParser().parseFromString(source, 'text/html')
				.querySelector('meta[name="description"]')!
				.getAttribute('content'),
			html,
		);
		expect((await descriptions.nth(index).textContent())!.trim(), href).toBe(declared?.trim());
	}

	// The English title leads the entry but stays quieter than the Chinese one:
	// smaller and grey.
	const english = first.locator('h2.title[lang="en"]');
	const chinese = first.locator('h2.title[lang="zh-Hans"]');
	await expect(first.locator('h2.title').nth(0)).toHaveAttribute('lang', 'en');
	const fontSize = (title: typeof english) =>
		title.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
	expect(await fontSize(english)).toBeLessThan(await fontSize(chinese));
	await expect(english.locator('a')).toHaveCSS('color', 'rgb(111, 77, 88)');
	await expect(chinese.locator('a')).toHaveCSS('color', 'rgb(43, 22, 38)');

	// Hovering a title highlights it, in either language.
	await english.locator('a').hover();
	await expect(english.locator('a')).toHaveCSS('color', 'rgb(125, 54, 26)');
	await chinese.locator('a').hover();
	await expect(chinese.locator('a')).toHaveCSS('color', 'rgb(125, 54, 26)');

	// Newest first, with date ties broken by the base post id, so the order does
	// not depend on how the collection happens to be loaded.
	const items = await posts.evaluateAll((elements) => elements.map((element) => ({
		date: Date.parse(element.querySelector('time')!.dateTime),
		id: (element.querySelector('h2.title[lang="zh-Hans"] a')!.getAttribute('href')!).replace(/^\/blog\//, '').replace(/\/$/, ''),
	})));
	expect(items).toEqual(items.toSorted((a, b) => b.date - a.date || a.id.localeCompare(b.id, 'en')));
});

test('the blog index displays publication dates in UTC', async ({ page }) => {
	await page.goto('/blog/');

	const dates = await page.locator('main time').evaluateAll((elements) => {
		const format = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
		return elements.map((element) => ({
			text: element.textContent?.trim(),
			expected: format.format(new Date((element as HTMLTimeElement).dateTime)),
		}));
	});
	expect(dates.length).toBeGreaterThan(0);
	expect(dates.map(({ text }) => text)).toEqual(dates.map(({ expected }) => expected));
});

for (const { path, lang, language } of [
	{ path: '/rss.xml', lang: 'en', language: 'en' },
	{ path: '/rss-zh.xml', lang: 'zh', language: 'zh-cn' },
]) {
	test(`${path} lists only ${lang} posts, newest first, breaking date ties by ID`, async ({ page, request }) => {
		const response = await request.get(path);
		await expect(response).toBeOK();

		const feed = await page.evaluate((xml) => {
			const doc = new DOMParser().parseFromString(xml, 'application/xml');
			return {
				language: doc.querySelector('channel > language')?.textContent,
				items: Array.from(doc.querySelectorAll('channel > item'), (item) => ({
					date: Date.parse(item.querySelector('pubDate')!.textContent!),
					link: item.querySelector('link')!.textContent!,
				})),
			};
		}, await response.text());
		expect(feed.language).toBe(language);
		const items = feed.items.map(({ date, link }) => ({
			date,
			id: new URL(link).pathname.slice('/blog/'.length, -1),
		}));
		expect(items.length).toBeGreaterThan(1);
		expect(items.every(({ date }) => Number.isFinite(date))).toBe(true);
		expect(items).toEqual(items.toSorted((a, b) => b.date - a.date || a.id.localeCompare(b.id, 'en')));

		for (const { id } of items) {
			const html = await (await request.get(`/blog/${id}/`)).text();
			expect(html.match(/<html lang="([^"]+)"/)?.[1].startsWith(lang), id).toBe(true);
		}
	});
}

test('every page links both language feeds', async ({ page }) => {
	await page.goto('/');
	const feeds = page.locator('link[rel="alternate"][type="application/rss+xml"]');
	await expect(feeds).toHaveCount(2);
	const hrefs = await feeds.evaluateAll((links) => links.map((link) => new URL((link as HTMLLinkElement).href).pathname));
	expect(hrefs).toEqual(['/rss.xml', '/rss-zh.xml']);
});

test('posts are shared as articles with the default image', async ({ page, request }) => {
	const meta = (property: string) => page.locator(`meta[property="${property}"]`);

	await page.goto('/blog/8b10b-encoding/');
	await expect(meta('og:type')).toHaveAttribute('content', 'article');
	const published = await meta('article:published_time').getAttribute('content');
	const dateTime = await page.locator('.title time').first().getAttribute('datetime');
	expect(published).toBe(dateTime);
	const image = await meta('og:image').getAttribute('content');
	expect(image).toBe('https://kele14.com/og-default.png');
	await expect(meta('og:image:width')).toHaveAttribute('content', '1200');
	await expect(meta('og:image:height')).toHaveAttribute('content', '630');
	await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image');
	await expect(await request.get(new URL(image!).pathname)).toBeOK();
});

for (const { path, locale } of [
	{ path: '/blog/8b10b-encoding/', locale: 'zh-CN' },
	{ path: '/blog/8b10b-encoding-en/', locale: 'en-US' },
]) {
	test(`${path} shows its date in the post's language`, async ({ page }) => {
		await page.goto(path);
		const time = page.locator('.title time').first();
		const expected = await time.evaluate(
			(element, locale) =>
				new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
					new Date((element as HTMLTimeElement).dateTime),
				),
			locale,
		);
		await expect(time).toHaveText(expected);
	});
}
