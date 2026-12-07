# 可乐 Si

Source of [kele14.com](https://kele14.com): a bilingual (Chinese/English) blog with notes on error-correcting codes, FPGA design and related topics, plus a few project pages. Built with [Astro](https://astro.build) and deployed on Cloudflare Pages.

## Features

- Chinese and English versions of each post, linked through a shared `translationKey`
- Math with KaTeX, numbered headings and a table of contents
- Interactive demos written as Astro components in MDX posts
- Light/dark theme and serif/sans font toggles, kept for the current tab only
- Giscus comments on the production site
- Separate RSS feeds per language (`/rss.xml` for English, `/rss-zh.xml` for Chinese), a sitemap and Open Graph data

## Project structure

```text
├── public/               # static files: favicon, images, 3D model, default share image
├── src/
│   ├── components/       # header, ToC, comments, interactive demos
│   ├── content/blog/     # posts (Markdown / MDX)
│   ├── layouts/          # post layout
│   ├── lib/              # demo logic, rehype plugin, RSS helper
│   ├── pages/            # routes, including the RSS endpoints
│   └── styles/global.css
├── tests/                # unit tests (node --test)
│   └── e2e/              # browser tests (Playwright)
├── astro.config.mjs
├── AGENTS.md             # working conventions: formatting, dev server, tests
└── DEPLOY.md             # Cloudflare Pages setup and how to write posts
```

## Commands

Requires Node 22.23.4 or later. Cloudflare builds with Node 26 (`.node-version`).

| Command                | Action                                                |
| :--------------------- | :---------------------------------------------------- |
| `npm install`          | Install dependencies                                  |
| `npm run dev`          | Start the dev server at `localhost:4321`              |
| `npm run build`        | Build the site into `dist/`                           |
| `npm run preview`      | Preview the production build                          |
| `npm run check`        | Type-check Astro and TypeScript files (`astro check`) |
| `npm test`             | Run unit tests                                        |
| `npm run test:e2e`     | Build, preview and run the Playwright browser tests   |
| `npm run test:e2e:ui`  | Open Playwright's interactive UI mode                 |

Browser tests use Playwright's bundled Chromium; install it once with `npx playwright install chromium`.

## Credit

The base theme comes from the Astro blog template, which is based on [Bear Blog](https://github.com/HermanMartinus/bearblog/).
