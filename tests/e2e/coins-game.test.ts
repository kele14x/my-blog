import { expect, test, type Locator, type Page } from '@playwright/test';

const locales = [
	{
		lang: 'zh-CN',
		path: '/blog/12-coins-game/',
		regionLabel: '十二枚硬币小游戏',
		heading: '动手试试：十二枚硬币',
		startHuman: '我先手',
		startComputer: '电脑先手',
		confirm: '取走所选硬币',
		clear: '取消选择',
		turn: {
			idle: '选择谁先手，开始新一局。',
			human: '轮到你了。',
			thinking: '电脑思考中…',
			win: '你赢了！电脑取走了最后一枚硬币。',
			loss: '电脑获胜。你取走了最后一枚硬币。',
		},
		selectionLimit: '每回合最多选择 2 枚硬币。请先取消一枚的选择。',
		adjacencyRequired: '两枚硬币必须在原来的位置上相邻，不能跨过空位。',
		selected: (numbers: number[]) => `已选第 ${numbers.join('、')} 枚。`,
		humanMove: (numbers: number[]) => `你取走了第 ${numbers.join('、')} 枚。`,
		humanMovePrefix: '你取走了第',
		computerMovePrefix: '电脑取走了第',
		coin: (number: number, removed = false) => `第 ${number} 枚硬币${removed ? '，已取走' : ''}`,
		noscript: '请启用 JavaScript 来玩这个小游戏；下方的文章和解题说明仍可正常阅读。',
	},
	{
		lang: 'en',
		path: '/blog/12-coins-game-en/',
		regionLabel: 'Twelve Coins game',
		heading: 'Try it: Twelve Coins',
		startHuman: 'I go first',
		startComputer: 'Computer goes first',
		confirm: 'Remove selected coins',
		clear: 'Clear selection',
		turn: {
			idle: 'Choose who goes first to start a new game.',
			human: 'Your turn.',
			thinking: 'Computer is thinking…',
			win: 'You win! The computer took the last coin.',
			loss: 'The computer wins. You took the last coin.',
		},
		selectionLimit: 'Select at most 2 coins per turn. Deselect one coin first.',
		adjacencyRequired: 'The two coins must be adjacent in their original positions; you cannot cross a gap.',
		selected: (numbers: number[]) =>
			`Selected ${numbers.length === 1 ? 'coin' : 'coins'} ${numbers.join(' and ')}.`,
		humanMove: (numbers: number[]) =>
			`You removed ${numbers.length === 1 ? 'coin' : 'coins'} ${numbers.join(' and ')}.`,
		humanMovePrefix: 'You removed',
		computerMovePrefix: 'The computer removed',
		coin: (number: number, removed = false) => `Coin ${number}${removed ? ', removed' : ''}`,
		noscript: 'Please enable JavaScript to play this game; the article and solution below remain readable.',
	},
] as const;

type Locale = (typeof locales)[number];

const COINS = 12;

const coin = (game: Locator, number: number) => game.locator(`[data-coin="${number - 1}"]`);
const action = (game: Locator, name: string) => game.locator(`[data-action="${name}"]`);
const remaining = (game: Locator) => game.locator('[data-remaining]');
const turn = (game: Locator) => game.locator('[data-turn]');
const moves = (game: Locator) => game.locator('[data-moves] li');

async function open(page: Page, locale: Locale) {
	await page.goto(locale.path);
	const game = page.locator('coins-game');
	await expect(game).toHaveCount(1);
	await expect(game).toHaveAttribute('lang', locale.lang);
	await expect(game).toHaveAccessibleName(locale.regionLabel);
	await expect(game.getByRole('heading', { name: locale.heading })).toBeVisible();
	// Upgraded and rendered: the setup buttons are the only enabled controls.
	await expect(action(game, 'start-human')).toBeEnabled();
	await expect(game.locator('button:disabled')).toHaveCount(COINS + 2);
	return game;
}

/** The lowest-numbered coin still on the board. */
function firstCoin(game: Locator) {
	return game.locator('button.coin:not([data-removed="true"])').first();
}

for (const locale of locales) {
	test.describe(`Twelve Coins ${locale.lang}`, () => {
		test('starts idle with every coin disabled and no moves', async ({ page }) => {
			const game = await open(page, locale);

			await expect(remaining(game)).toHaveText(String(COINS));
			await expect(turn(game)).toHaveText(locale.turn.idle);
			await expect(moves(game)).toHaveCount(0);
			await expect(action(game, 'confirm')).toBeDisabled();
			await expect(action(game, 'clear')).toBeDisabled();
			for (let number = 1; number <= COINS; number++) {
				await expect(coin(game, number)).toBeDisabled();
				await expect(coin(game, number)).toHaveAttribute('aria-pressed', 'false');
				await expect(coin(game, number)).toHaveAccessibleName(locale.coin(number));
			}
		});

		test('selecting coins toggles them and gates the confirm and clear buttons', async ({ page }) => {
			const game = await open(page, locale);
			await action(game, 'start-human').click();
			await expect(turn(game)).toHaveText(locale.turn.human);

			await coin(game, 3).click();
			await expect(coin(game, 3)).toHaveAttribute('aria-pressed', 'true');
			await expect(game.locator('[data-selection]')).toHaveText(locale.selected([3]));
			await expect(action(game, 'confirm')).toBeEnabled();
			await expect(action(game, 'clear')).toBeEnabled();

			// A second coin next to the first is a legal pair.
			await coin(game, 4).click();
			await expect(game.locator('[data-selection]')).toHaveText(locale.selected([3, 4]));

			// Selecting again deselects.
			await coin(game, 4).click();
			await expect(coin(game, 4)).toHaveAttribute('aria-pressed', 'false');
			await expect(game.locator('[data-selection]')).toHaveText(locale.selected([3]));

			await action(game, 'clear').click();
			await expect(coin(game, 3)).toHaveAttribute('aria-pressed', 'false');
			await expect(game.locator('[data-selection]')).toHaveText('');
			await expect(action(game, 'confirm')).toBeDisabled();
			await expect(action(game, 'clear')).toBeDisabled();
			// Clearing moves focus back onto the board for keyboard play.
			await expect(coin(game, 1)).toBeFocused();
		});

		test('rejects a separated pair and a third coin without changing the selection', async ({ page }) => {
			const game = await open(page, locale);
			await action(game, 'start-human').click();

			await coin(game, 1).click();
			await coin(game, 3).click();
			await expect(game.locator('[data-feedback]')).toHaveText(locale.adjacencyRequired);
			await expect(coin(game, 3)).toHaveAttribute('aria-pressed', 'false');
			await expect(game.locator('[data-selection]')).toHaveText(locale.selected([1]));

			await coin(game, 2).click();
			await expect(game.locator('[data-feedback]')).toHaveText('');
			await coin(game, 4).click();
			await expect(game.locator('[data-feedback]')).toHaveText(locale.selectionLimit);
			await expect(coin(game, 4)).toHaveAttribute('aria-pressed', 'false');
			await expect(game.locator('[data-selection]')).toHaveText(locale.selected([1, 2]));
		});

		test('a confirmed move removes the coins, then the computer answers', async ({ page }) => {
			const game = await open(page, locale);
			await action(game, 'start-human').click();

			await coin(game, 1).click();
			await action(game, 'confirm').click();

			await expect(remaining(game)).toHaveText(String(COINS - 1));
			await expect(coin(game, 1)).toHaveAttribute('data-removed', 'true');
			await expect(coin(game, 1)).toBeDisabled();
			await expect(coin(game, 1)).toHaveAccessibleName(locale.coin(1, true));
			await expect(moves(game).first()).toHaveText(locale.humanMove([1]));
			// While the computer thinks, the board is busy and untouchable.
			await expect(turn(game)).toHaveText(locale.turn.thinking);
			await expect(game.locator('.board-scroll')).toHaveAttribute('aria-busy', 'true');
			await expect(action(game, 'confirm')).toBeDisabled();

			await expect(turn(game)).toHaveText(locale.turn.human);
			await expect(moves(game)).toHaveCount(2);
			await expect(game.locator('.board-scroll')).toHaveAttribute('aria-busy', 'false');
			// The computer took one or two coins.
			await expect(remaining(game)).toHaveText(/^(9|10)$/);
		});

		test('confirming from the keyboard keeps focus on the board', async ({ page }) => {
			const game = await open(page, locale);
			await action(game, 'start-human').click();

			await coin(game, 2).focus();
			await page.keyboard.press('Enter');
			await expect(coin(game, 2)).toHaveAttribute('aria-pressed', 'true');
			await action(game, 'confirm').focus();
			await page.keyboard.press('Enter');

			// The confirm button is disabled while the computer thinks, so focus
			// would otherwise be dropped on the body.
			await expect(game.locator('.board-scroll')).toBeFocused();
			await expect(turn(game)).toHaveText(locale.turn.human, { timeout: 10_000 });
		});

		test('the computer can open, and its move is logged first', async ({ page }) => {
			const game = await open(page, locale);
			await action(game, 'start-computer').click();

			await expect(turn(game)).toHaveText(locale.turn.thinking);
			await expect(coin(game, 1)).toBeDisabled();
			await expect(turn(game)).toHaveText(locale.turn.human);
			await expect(moves(game)).toHaveCount(1);
			await expect(moves(game).first()).toHaveText(new RegExp(`^${locale.computerMovePrefix}`));
			await expect(remaining(game)).toHaveText(/^(10|11)$/);
		});

		test('a full game ends with the loser holding the last coin, and can be restarted', async ({ page }) => {
			const game = await open(page, locale);
			await action(game, 'start-human').click();

			// Always take the lowest coin still on the board; the computer's
			// replies are deterministic, so this game always plays out the same.
			for (let step = 0; step < 2 * COINS; step++) {
				if ((await turn(game).textContent())!.trim() !== locale.turn.human) break;
				const logged = await moves(game).count();
				await firstCoin(game).click();
				await action(game, 'confirm').click();
				// The move is logged before the computer starts thinking, so this
				// never races the reply.
				await expect(moves(game)).toHaveCount(logged + 1);
				await expect(turn(game)).not.toHaveText(locale.turn.thinking);
			}

			await expect(remaining(game)).toHaveText('0');
			await expect(game.locator('button.coin[data-removed="true"]')).toHaveCount(COINS);
			const status = (await turn(game).textContent())!.trim();
			const lastMove = (await moves(game).last().textContent())!.trim();
			expect([locale.turn.win, locale.turn.loss]).toContain(status);
			// Whoever took the last coin lost, so the final log entry names the loser.
			expect(lastMove.startsWith(status === locale.turn.win ? locale.computerMovePrefix : locale.humanMovePrefix)).toBe(true);
			await expect(action(game, 'confirm')).toBeDisabled();

			// Restarting clears the board, the log and the selection.
			await action(game, 'start-human').click();
			await expect(remaining(game)).toHaveText(String(COINS));
			await expect(moves(game)).toHaveCount(0);
			await expect(game.locator('button.coin[data-removed="true"]')).toHaveCount(0);
			await expect(game.locator('[data-selection]')).toHaveText('');
			await expect(turn(game)).toHaveText(locale.turn.human);
		});

		test('narrow screens scroll the board without overflowing the page', async ({ page }) => {
			await page.setViewportSize({ width: 375, height: 812 });
			const game = await open(page, locale);

			const widths = await page.evaluate(() => ({
				scroll: document.documentElement.scrollWidth,
				client: document.documentElement.clientWidth,
			}));
			expect(widths.scroll).toBeLessThanOrEqual(widths.client);

			const board = game.locator('.board-scroll');
			const size = await board.evaluate((element) => ({ client: element.clientWidth, scroll: element.scrollWidth }));
			expect(size.scroll).toBeGreaterThan(size.client);
			await board.focus();
			await page.keyboard.press('ArrowRight');
			await expect.poll(() => board.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);

			// Every control stays a comfortable tap target.
			const sizes = await game.locator('button').evaluateAll((buttons) =>
				buttons.map((button) => button.getBoundingClientRect().height),
			);
			expect(sizes).toHaveLength(COINS + 4);
			for (const height of sizes) expect(height).toBeGreaterThanOrEqual(44);
		});

		test.describe('without JavaScript', () => {
			test.use({ javaScriptEnabled: false });

			test('shows the notice and leaves every control disabled', async ({ page }) => {
				await page.goto(locale.path);
				const game = page.locator('coins-game');
				await expect(game.locator('noscript p')).toHaveText(locale.noscript);
				await expect(game.locator('button')).toHaveCount(COINS + 4);
				for (const button of await game.locator('button').all()) await expect(button).toBeDisabled();
				await expect(remaining(game)).toHaveText(String(COINS));
				await expect(turn(game)).toHaveText(locale.turn.idle);
			});
		});
	});
}
