import type { LanguageRegistration } from 'shiki';

export const systemrdlGrammar: LanguageRegistration = {
	name: 'systemrdl',
	aliases: ['rdl'],
	scopeName: 'source.systemrdl',
	fileTypes: ['rdl'],
	patterns: [
		{ include: '#comments' },
		{ include: '#strings' },
		{ include: '#preprocessor' },
		{ include: '#properties' },
		{ include: '#storage-types' },
		{ include: '#keywords' },
		{ include: '#constants' },
		{ include: '#numbers' },
		{ include: '#operators' },
		{ include: '#punctuation' },
	],
	repository: {
		comments: {
			patterns: [
				{
					name: 'comment.line.double-slash.systemrdl',
					match: '//.*$',
				},
				{
					name: 'comment.block.systemrdl',
					begin: '/\\*',
					end: '\\*/',
				},
			],
		},
		strings: {
			name: 'string.quoted.double.systemrdl',
			begin: '"',
			end: '"',
			patterns: [
				{
					name: 'constant.character.escape.systemrdl',
					match: '\\\\.',
				},
			],
		},
		preprocessor: {
			name: 'meta.preprocessor.systemrdl',
			match: '`(?:include|define|ifdef|ifndef|else|elsif|endif|undef|line)\\b',
		},
		properties: {
			name: 'support.type.property-name.systemrdl',
			match:
				'\\b(?:sw|hw|onread|onwrite|reset|resetsignal|singlepulse|we|wel|hwclr|hwset|swwe|swwel|swmod|swacc|hwenable|hwmask|swmask|name|desc|regwidth|accesswidth|mementries|memwidth|alignment|addressing|lsb0|msb0|bigendian|littleendian|bridge|shared|donttest|dontcompare|ispresent|precedence|counter|incr|decr|intr|halt)\\b(?=\\s*(?:=|;))',
		},
		'storage-types': {
			name: 'storage.type.systemrdl',
			match:
				'\\b(?:addrmap|regfile|reg|field|mem|signal|enum|struct|constraint|property|alias|component|type)\\b',
		},
		keywords: {
			name: 'keyword.control.systemrdl',
			match:
				'\\b(?:default|external|internal|abstract|sharedextbus|errextbus|all|this|ref|encode|inside|unsigned|longint|bit|boolean|string|accesstype|addressingtype|onreadtype|onwritetype|precedencetype)\\b',
		},
		constants: {
			name: 'constant.language.systemrdl',
			match:
				'\\b(?:rw1|w1|rw|r|w|na|rclr|rset|ruser|woset|woclr|wot|wzs|wzc|wzt|wclr|wset|wuser|compact|regalign|fullalign|true|false)\\b',
		},
		numbers: {
			patterns: [
				{
					name: 'constant.numeric.hex.systemrdl',
					match: '\\b0[xX][0-9a-fA-F_]+\\b',
				},
				{
					name: 'constant.numeric.based.systemrdl',
					match: "\\b\\d+'[bBdDhHoO][0-9a-fA-F_xXzZ]+\\b",
				},
				{
					name: 'constant.numeric.decimal.systemrdl',
					match: '\\b\\d+\\b',
				},
			],
		},
		operators: {
			name: 'keyword.operator.systemrdl',
			match: '@|\\+=|%=|->|=|:',
		},
		punctuation: {
			name: 'punctuation.section.systemrdl',
			match: '[\\{\\}\\[\\]\\(\\);,\\.]',
		},
	},
};
