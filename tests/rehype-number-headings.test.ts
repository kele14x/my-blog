import assert from 'node:assert/strict';
import test from 'node:test';
import type { Element, ElementContent, Root } from 'hast';
import rehypeNumberHeadings from '../src/lib/rehype-number-headings.ts';

const heading = (depth: number, value: string): Element => ({
	type: 'element',
	tagName: `h${depth}`,
	properties: {},
	children: [{ type: 'text', value }],
});

function textOf(node: ElementContent): string {
	if (node.type === 'text') {
		return node.value;
	}
	return node.type === 'element' ? node.children.map(textOf).join('') : '';
}

/** The number each heading was given, in document order. */
function numbers(...children: ElementContent[]): (string | undefined)[] {
	const tree: Root = { type: 'root', children };
	rehypeNumberHeadings()(tree);
	return tree.children
		.filter((node): node is Element => node.type === 'element')
		.map((node) => {
			const first = node.children[0];
			return first?.type === 'element' ? String(first.properties?.dataNumber) : undefined;
		});
}

/** The text each heading still exposes, in document order. */
function texts(...children: ElementContent[]): string[] {
	const tree: Root = { type: 'root', children };
	rehypeNumberHeadings()(tree);
	return tree.children.filter((node): node is Element => node.type === 'element').map((node) => textOf(node));
}

test('h2, h3 and h4 become 1, 1.2 and 1.2.3 without a trailing dot', () => {
	assert.deepEqual(
		numbers(heading(2, 'Encoder'), heading(3, 'Tables'), heading(4, '5b/6b'), heading(3, 'State machine'), heading(2, 'Decoder')),
		['1', '1.1', '1.1.1', '1.2', '2'],
	);
});

test('deeper counters reset when a shallower heading starts', () => {
	assert.deepEqual(
		numbers(heading(2, 'A'), heading(4, 'deep'), heading(2, 'B'), heading(3, 'b'), heading(3, 'c')),
		['1', '1.0.1', '2', '2.1', '2.2'],
	);
});

test('an h1 in the body is left alone and does not count', () => {
	assert.deepEqual(numbers(heading(1, 'Title'), heading(2, 'A'), heading(2, 'B')), [undefined, '1', '2']);
});

test('the number stays out of the heading text, so ids and the ToC never include it', () => {
	assert.deepEqual(
		texts(heading(2, 'Encoder'), heading(3, 'Tables'), heading(2, 'Decoder')),
		['Encoder', 'Tables', 'Decoder'],
	);
});

test('the number sits in its own empty span ahead of the existing heading content', () => {
	const section: Element = {
		type: 'element',
		tagName: 'h3',
		properties: {},
		children: [{ type: 'element', tagName: 'span', properties: { className: ['katex'] }, children: [{ type: 'text', value: 'GF(2)' }] }],
	};
	const tree: Root = { type: 'root', children: [heading(2, 'A'), section] };
	rehypeNumberHeadings()(tree);
	assert.deepEqual(section.children[0], {
		type: 'element',
		tagName: 'span',
		properties: { className: ['heading-number'], dataNumber: '1.1' },
		children: [],
	});
	assert.equal(textOf(section.children[1]), 'GF(2)');
});
