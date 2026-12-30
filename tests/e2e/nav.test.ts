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
		if (font === 'serif') {
			await page.locator('#settings-toggle').click();
			await page.locator('#site-settings').getByRole('radio', { name: 'Serif', exact: true }).check();
			await page.keyboard.press('Escape');
		}
		const home = await navRects(page);

		await page.getByRole('link', { name: 'Blog', exact: true }).click();
		await expect(page.locator('.internal-links a.active')).toHaveText('Blog', { useInnerText: true });
		expect(await navRects(page)).toEqual(home);

		await page.getByRole('link', { name: 'Home', exact: true }).click();
		await expect(page.locator('.internal-links a.active')).toHaveText('Home', { useInnerText: true });
		expect(await navRects(page)).toEqual(home);
	});
}

test('site language changes the static pages in place and persists through navigation', async ({ page }) => {
	await page.goto('/');
	const root = page.locator('html');
	const nav = page.locator('.internal-links');
	const headline = page.getByRole('main').getByRole('heading', { level: 1 });
	const settings = page.locator('#site-settings');
	const toggle = page.locator('#settings-toggle');
	const english = settings.getByRole('radio', { name: 'English', exact: true });
	const chinese = settings.getByRole('radio', { name: '中文', exact: true });
	const recentLinks = page.locator('#home-blog + ul').getByRole('link');
	await expect(recentLinks).toHaveCount(4);
	const englishPosts = await recentLinks.evaluateAll((links) => links.map((link) => link.getAttribute('href')));
	expect(await recentLinks.evaluateAll((links) => links.map((link) => link.getAttribute('hreflang'))))
		.toEqual(Array(4).fill('en'));
	await expect(root).toHaveAttribute('data-site-lang', 'en');
	await expect(root).toHaveAttribute('lang', 'en');
	await toggle.click();
	await expect(english).toBeChecked();
	await chinese.click();
	await expect(page).toHaveURL('/');
	await expect(root).toHaveAttribute('data-site-lang', 'zh');
	await expect(root).toHaveAttribute('lang', /^zh(?:-|$)/);
	await expect(headline).toHaveText('硬件、RTL 与编程笔记', { useInnerText: true });
	await expect(recentLinks).toHaveCount(4);
	const chinesePosts = await recentLinks.evaluateAll((links) => links.map((link) => link.getAttribute('href')));
	expect(chinesePosts).toEqual(englishPosts.map((href) => href?.replace(/-en\/$/, '/')));
	expect(await recentLinks.evaluateAll((links) => links.map((link) => link.getAttribute('hreflang'))))
		.toEqual(Array(4).fill('zh-Hans'));
	await expect(nav.getByRole('link')).toHaveText(['首页', '项目', '博客', '关于'], { useInnerText: true });
	await expect(toggle).toHaveAccessibleName('设置');
	await expect(settings).toBeVisible();
	await expect(chinese).toBeChecked();
	await page.keyboard.press('Escape');

	await nav.getByRole('link', { name: '项目', exact: true }).click();
	await expect(page).toHaveURL(/\/projects\/?$/);
	const projectsURL = page.url();
	await expect(root).toHaveAttribute('data-site-lang', 'zh');
	await expect(root).toHaveAttribute('lang', /^zh(?:-|$)/);
	await expect(headline).toHaveText('项目', { useInnerText: true });
	await toggle.click();
	await expect(chinese).toBeChecked();
	await english.click();
	await expect(page).toHaveURL(projectsURL);
	await expect(root).toHaveAttribute('data-site-lang', 'en');
	await expect(root).toHaveAttribute('lang', 'en');
	await expect(nav.getByRole('link')).toHaveText(['Home', 'Projects', 'Blog', 'About'], { useInnerText: true });
	await expect(toggle).toHaveAccessibleName('Settings');
});

test('the settings dropdown stays right-aligned in the narrow navigation', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 720 });
	await page.goto('/');
	const nav = page.getByRole('navigation');
	const toggle = page.locator('#settings-toggle');
	const settings = page.locator('#site-settings');
	await toggle.click();
	await expect(settings).toBeVisible();

	for (const language of ['English', '中文']) {
		await settings.getByRole('radio', { name: language, exact: true }).click();
		const navBox = (await nav.boundingBox())!;
		const toggleBox = (await toggle.boundingBox())!;
		const lastLinkBox = (await nav.locator(LINKS).last().boundingBox())!;
		const settingsBox = (await settings.boundingBox())!;
		const right = toggleBox.x + toggleBox.width;

		expect(right).toBeCloseTo(navBox.x + navBox.width, 0);
		expect(toggleBox.y + toggleBox.height / 2).toBeCloseTo(lastLinkBox.y + lastLinkBox.height / 2, 0);
		expect(settingsBox.x + settingsBox.width).toBeCloseTo(right, 0);
		expect(settingsBox.y).toBeGreaterThanOrEqual(toggleBox.y + toggleBox.height);
	}
});

test('the Projects navigation opens the Bus Generator project page', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 720 });
	await page.goto('/');
	await page.getByRole('navigation').getByRole('link', { name: 'Projects', exact: true }).click();

	await expect(page).toHaveURL(/\/projects\/?$/);
	await expect(page).toHaveTitle('Projects | kele14.com');
	await expect(page.locator('.internal-links a.active')).toHaveText('Projects', { useInnerText: true });
	const main = page.getByRole('main');
	await expect(main.getByRole('heading', { level: 1 })).toHaveText('Projects', { useInnerText: true });
	await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
	await main.getByRole('link', { name: 'Bus Generator', exact: true }).click();

	await expect(page).toHaveURL('/projects/bus-generator/');
	await expect(page).toHaveTitle('Bus Generator | kele14.com');
	await expect(page.locator('.internal-links a.active')).toHaveText('Projects', { useInnerText: true });
	await expect(main.getByRole('heading', { level: 1 })).toHaveText('Bus Generator', { useInnerText: true });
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
	await expect(heading).toHaveText('Hardware, RTL & Coding Notes', { useInnerText: true });
	await expect(heading).toBeVisible();
	await expect(main.locator('.tagline')).toContainText('FPGA/ASIC architecture', { useInnerText: true });
	await expect(main.getByRole('heading', { level: 2 })).toHaveText(['Projects', 'Recent Posts'], { useInnerText: true });
	const blog = main.getByRole('region', { name: 'Recent Posts', exact: true });
	await expect(blog.getByRole('listitem')).toHaveCount(4);
	await expect(blog.getByRole('link', { name: 'All posts →' })).toHaveAttribute('href', '/blog/');
	const projects = main.getByRole('region', { name: 'Projects', exact: true });
	const project = projects.getByRole('listitem').filter({ hasText: 'Bus Generator' });
	await expect(project).toContainText('Verilog AXI4-Lite control and status register', { useInnerText: true });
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

test('the blog index shows one translation per post and switches it in place, newest first', async ({ page, request }) => {
	await page.emulateMedia({ colorScheme: 'light' });
	await page.goto('/blog/');
	await expect(page).toHaveTitle('Blog | kele14.com');

	const main = page.getByRole('main');
	await expect(main.getByRole('heading', { level: 1 })).toHaveText('Blog', { useInnerText: true });
	const posts = main.getByRole('listitem');
	const postCount = await posts.count();
	expect(postCount).toBeGreaterThan(1);

	const first = posts.first();
	const links = main.getByRole('link');
	const firstLink = first.getByRole('link');
	const settings = page.locator('#site-settings');
	const toggle = page.locator('#settings-toggle');
	const hrefs = [];

	for (const lang of ['en', 'zh-Hans'] as const) {
		if (lang === 'zh-Hans') {
			await toggle.click();
			await settings.getByRole('radio', { name: '中文', exact: true }).click();
			await page.keyboard.press('Escape');
			await expect(page).toHaveURL('/blog/');
			await expect(main.getByRole('heading', { level: 1 })).toHaveText('博客', { useInnerText: true });
		}

		await expect(links).toHaveCount(postCount);
		await expect(main.getByRole('heading', { level: 2 })).toHaveCount(postCount);
		await expect(main.locator('.description:visible')).toHaveCount(postCount);
		expect(await links.evaluateAll((elements) => elements.map((link) => link.getAttribute('hreflang'))))
			.toEqual(Array(postCount).fill(lang));

		const href = (await firstLink.getAttribute('href'))!;
		hrefs.push(href);
		const response = await request.get(href);
		await expect(response).toBeOK();
		const declared = await page.evaluate(
			(source) => new DOMParser().parseFromString(source, 'text/html')
				.querySelector('meta[name="description"]')!
				.getAttribute('content'),
			await response.text(),
		);
		await expect(first.locator('.description:visible')).toHaveText(declared!.trim());
		await firstLink.hover();
		await expect(firstLink).toHaveCSS('color', 'rgb(125, 54, 26)');
	}
	expect(new Set(hrefs).size).toBe(2);

	// Newest first, with date ties broken by the base post id.
	const items = await posts.evaluateAll((elements) => elements.map((element) => ({
		date: Date.parse(element.querySelector('time')!.dateTime),
		id: (element.querySelector('a[hreflang="zh-Hans"]')!.getAttribute('href')!).replace(/^\/blog\//, '').replace(/\/$/, ''),
	})));
	expect(items).toEqual(items.toSorted((a, b) => b.date - a.date || a.id.localeCompare(b.id, 'en')));

	await page.reload();
	await expect(firstLink).toHaveAttribute('href', hrefs[1]);
	await toggle.click();
	await settings.getByRole('radio', { name: 'English', exact: true }).click();
	await expect(firstLink).toHaveAttribute('href', hrefs[0]);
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
