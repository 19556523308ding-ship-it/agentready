# agent-ready

Zero-server, build-time agent-readability check & markdown generation for static sites.

Humans read your pages as rendered HTML. AI agents read them as text — and most of your HTML (navigation, scripts, styles) is noise to them. `agent-ready` inspects a **built static site directory** (your `dist/`), reports what agents can and cannot find, and generates the plain-text files they look for: an `llms.txt` index and a markdown sibling for every page. Everything runs locally at build time. No server, no middleware, no account, no telemetry.

> This tool checks facts about files. It does **not** guarantee that any AI system will recommend or cite your site.

## Install & usage

```bash
# once published:
npx agent-ready check ./dist
npx agent-ready generate ./dist

# from a checkout:
node bin/agent-ready.js check ./dist [--json]
node bin/agent-ready.js generate ./dist [--out <dir>] [--force]
```

Requires Node.js >= 18. Zero runtime dependencies.

### `check <distDir>`

Prints three sections — **Facts / Risks / Recommendations** — and never a score:

- `llms.txt` present? Does it have an H1 and links? `llms-full.txt` present (optional)?
- `robots.txt` present? Which known AI crawlers does it name (list in `data/ai-bots.json`)?
- `sitemap.xml` present? How many URLs vs. how many built pages (drift check)?
- Does every page have a canonical URL? Does every page have a `.md` sibling?
- Homepage Open Graph tags? Total HTML size and estimated token count?

Every line states its basis (how it was detected). The report ends with the disclaimer above.

### `generate <distDir> [--out <dir>] [--force]`

- Writes a `.md` sibling for every page: main content converted to markdown (headings, paragraphs, links, lists, code blocks), with navigation, footer, scripts and styles stripped.
- Writes `llms.txt` following the llms.txt convention (H1, summary blockquote, link sections) from your sitemap and page titles/descriptions.
- Writes a commented starter `robots.txt` **only if neither the source dist nor the output directory has one**, with example groups for common AI crawlers — edit it to your own policy. If your dist already carries a `robots.txt`, generate leaves it alone and says so.
- Existing files are never overwritten unless you pass `--force` — and `robots.txt` is **never** overwritten, not even with `--force`. The output lists everything that was skipped, and why.

## How it compares

| | agent-ready (this tool) | returnmd | Cloudflare Markdown for Agents |
|---|---|---|---|
| When it runs | Build time, on your machine / CI | Runtime, as middleware in your app | Runtime, at Cloudflare's edge |
| Needs a server or worker | No — plain files in your dist | Yes — a supported app runtime (Next.js, Astro SSR, Workers, …) | Yes — Cloudflare-proxied site, plan-dependent |
| Agent detection / analytics | No (v0.1 checks files only) | Yes — classifies visiting agents and reports traffic | Limited — conversion, not a full agent analytics product |
| Serves markdown | As static `.md` files you deploy | On request, converted/cached per visit | On request, via content negotiation |
| llms.txt / robots.txt generation | Yes, at build time | Yes | No |
| Price / licence | Free, MIT | Free, MIT (open-source package) | Part of Cloudflare plans |

Honest summary: if you run an app server and want live agent analytics, returnmd does more. If your site is a static build (Astro, Hugo, Eleventy, plain HTML) deployed to Cloudflare Pages, Netlify or GitHub Pages, there is no runtime to plug middleware into — that is the gap this tool fills.

## Names

- npm package: `agent-ready` (fallback if the name is taken at publish time: `@getpicforge/agent-ready`)
- CLI command: `agent-ready`
- GitHub repository: `agentready`

## Monitoring (not in v0.1)

A hosted watch that re-checks your deployed files and flags drift (a pricing page that changed while `pricing.md` did not) is being considered. No features or prices are promised here; if you want to be on the waitlist, open an issue with your site URL.

## Licence

MIT © Ding Xiang
