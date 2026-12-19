import type { CollectionEntry } from 'astro:content';

export interface GroupedBlogPost {
	base: CollectionEntry<'blog'>;
	translations: CollectionEntry<'blog'>[];
	tags: string[];
}

export function groupBlogPosts(entries: CollectionEntry<'blog'>[]): GroupedBlogPost[] {
	const groups = new Map<string, CollectionEntry<'blog'>[]>();
	for (const entry of entries) {
		const key = entry.data.translationKey ?? entry.id;
		const group = groups.get(key);
		if (group) group.push(entry);
		else groups.set(key, [entry]);
	}

	return [...groups.values()]
		.map((translations) => {
			const sorted = translations.toSorted((a, b) => a.data.lang.localeCompare(b.data.lang, 'en'));
			// The base post (the one whose id is the translationKey) dates the group.
			const base = sorted.find((entry) => entry.id === entry.data.translationKey) ?? sorted[0];
			const tags = [...new Set(base.data.tags)];
			return { translations: sorted, base, tags };
		})
		// Break date ties by id, like the RSS feeds do, so the order never depends
		// on the order the collection happens to be loaded in.
		.sort(
			(a, b) =>
				b.base.data.pubDate.valueOf() - a.base.data.pubDate.valueOf() ||
				a.base.id.localeCompare(b.base.id, 'en'),
		);
}
