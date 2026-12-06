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

test('Home has Projects and Blog sections without an H1', async ({ page }) => {
	await page.goto('/');
	await expect(page).toHaveTitle('Home | kele14.com');
	const siteLink = page.getByRole('navigation').getByRole('link', { name: '可乐 Si', exact: true });
	await expect(siteLink).toHaveAttribute('href', '/');
	const icon = siteLink.locator('img');
	await expect(icon).toBeVisible();
	await expect(icon).toHaveJSProperty('naturalWidth', 128);
	await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
	const main = page.getByRole('main');
	await expect(main.getByRole('heading', { level: 2 })).toHaveText(['Projects', 'Blog']);
	const blog = main.getByRole('region', { name: 'Blog', exact: true });
	await expect(blog.getByRole('link', { name: 'Read the blog' })).toHaveAttribute('href', '/blog');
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

test('the blog index uses a page heading and highlights post titles and dates on hover', async ({ page }) => {
	await page.emulateMedia({ colorScheme: 'light' });
	await page.goto('/blog/');
	await expect(page).toHaveTitle('Blog | kele14.com');

	const main = page.getByRole('main');
	await expect(main.getByRole('heading', { level: 1 })).toHaveText('Blog');
	const posts = main.getByRole('listitem');
	await expect(main.getByRole('heading', { level: 2 })).toHaveCount(await posts.count());

	const post = posts.first();
	const title = post.getByRole('heading', { level: 2 });
	await title.hover();
	await expect(title).toHaveCSS('color', 'rgb(35, 55, 255)');
	await expect(post.locator('time')).toHaveCSS('color', 'rgb(35, 55, 255)');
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

test('the RSS feed lists newest posts first, breaking date ties by ID', async ({ page, request }) => {
	const response = await request.get('/rss.xml');
	await expect(response).toBeOK();

	const items = await page.evaluate((xml) => {
		const feed = new DOMParser().parseFromString(xml, 'application/xml');
		return Array.from(feed.querySelectorAll('channel > item'), (item) => ({
			date: Date.parse(item.querySelector('pubDate')!.textContent!),
			id: new URL(item.querySelector('link')!.textContent!).pathname.slice('/blog/'.length, -1),
		}));
	}, await response.text());
	expect(items.length).toBeGreaterThan(1);
	expect(items.every(({ date }) => Number.isFinite(date))).toBe(true);
	expect(items).toEqual(items.toSorted((a, b) => b.date - a.date || a.id.localeCompare(b.id, 'en')));
});
