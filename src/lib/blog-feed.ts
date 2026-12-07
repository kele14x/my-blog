import type { APIContext } from 'astro';
import { getCollection } from 'astro:content';
import rss from '@astrojs/rss';
import { SITE_DESCRIPTION, SITE_TITLE } from '../consts';

/** RSS feed holding only the posts written in one language. */
export async function blogFeed(context: APIContext, feedLang: 'en' | 'zh') {
	const posts = (await getCollection('blog'))
		.filter((post) => (post.data.lang?.startsWith('zh') ? 'zh' : 'en') === feedLang)
		.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf() || a.id.localeCompare(b.id, 'en'));
	return rss({
		title: feedLang === 'zh' ? `${SITE_TITLE}（中文）` : `${SITE_TITLE} (English)`,
		description: SITE_DESCRIPTION,
		site: context.site!,
		customData: `<language>${feedLang === 'zh' ? 'zh-cn' : 'en'}</language>`,
		items: posts.map((post) => ({
			title: post.data.title,
			description: post.data.description,
			pubDate: post.data.pubDate,
			link: `/blog/${post.id}/`,
		})),
	});
}
