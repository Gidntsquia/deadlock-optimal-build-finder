# AGENTS.md

Static React app that generates Deadlock hero builds in the browser from a local data snapshot. No backend.

## Stack

- React 19, TypeScript 6, Vite 8, npm (not Bun). Node 18+ (dev box runs 24).
- Lint: oxlint (`npm run lint`). `npm run ui-lint` bans stock Tailwind palette classes, off-token
  colors, raw gradients, and oversized radii/shadows in `src/**/*.tsx` (excludes `src/components/ui/`),
  and also scans `src/index.css` itself for off-scale `border-radius` (must be 4px/8px/9999px/50%),
  off-grid spacing (0/1/2/multiples-of-4), any blurred `box-shadow`, raw gradients, and raw
  hex/rgb(a) colors outside the `:root`/`@theme inline` token block. Violations are reported as
  `file:line: rule — snippet`. `node scripts/ui-lint.mjs --self-test` plants one known-bad case per
  rule (tsx + each CSS rule) and must report all of them caught.
- Browser checks: Playwright, `npm run verify:browser` (`vite build` only, no tsc; run `npx tsc -b` separately. It serves `dist/` on
  :4173 and runs `scripts/browser-check.mjs` — port 4173 must be free; run in the foreground
  and let it finish, don't background it). The script is one tour: it opens the app once (one browser, one page) and walks desktop build, details, item sheet, hero picker/arrows/styles, a
  sampled fit check, share, error recovery, phone layout, axe (~48 checks, ~12s; no fixed sleeps, use `frames()`/`waitFor*`; screenshots only when `SHOT_DIR` is set; motion is reduced from the phone step on). It starts its own `vite preview`. Set `SHOT_DIR=docs/ui/after` (or any dir) to control
  where screenshots land; default is `screenshots/` (gitignored). Add new checks as steps in that tour, not as new page loads.
  Includes `@axe-core/playwright` scans (desktop, phone with item sheet open and closed) — must report 0 serious/critical violations.
  `npm test` = verify and the tour run side by side via `scripts/test.mjs` (~15s). `npm run test:full` = tsc + the same (before merge).
  Logic checks: `npm run verify`. Typecheck: `npx tsc -b`. Format: `npx prettier --check/--write`.
- Pages: `src/Shell.tsx` owns the page (URL path under the Vite base, `pushState` + `popstate`): the build finder at `<base>`
  (`?hero=&style=` unchanged) and the tier list at `<base>tier-list/` (`src/pages/TierList.tsx`, rule in `src/tiers.ts` and
  `docs/tier-list.md`, data `public/data/hero-stats.json` from `fetch-data`, `--hero-stats-only` for just that). The same page switches
  between Heroes and Items (`?list=`; a Corrupted Items list is hidden while `SHOW_CORRUPTION` in `src/features.ts` is false: the game removed corrupting, so every corruption display point is gated by that one constant and the generator/fetch code stays); the item lists read `public/data/item-stats.json`, written with hero-stats. Clicking an item opens the build screen's item sheet (`ItemCard`, `extra` slot) with its tier, win rate, price average, games and the rarity-discounted score the tier comes from (rule in `docs/tier-list.md`); arrows step through the list. On desktop the item icons are sized in JS (`fitIconSize`) so every row fits the screen with no scroll; on phone they fill the row width in a grid. `vite.config.ts`
  copies `dist/index.html` to `dist/tier-list/index.html` and `404.html` so direct loads work on Pages. Add a page = a route in
  `src/route.ts` + a copy in that plugin.
- Top nav (`components/NavBar.tsx`, `<header class="nav">`, height `--nav-h` 36px (44px on phone)) is on every page: logo (`favicon.svg`), name,
  Build Finder, Tier List, Street Brawl (external link), and a "by GidntSquia" credit link at the right (hidden on phone; the tier list footer also credits). The tier list page must fit one screen at >=900px wide (checked at 1440x900 and 1920x1080). Layout heights subtract `--nav-h`; keep new full-height rules doing so.
  Favicon links in `index.html` carry `?v=2`: browsers cache tab icons hard, bump it when the icon changes.
- Screen layout: one in-game style build window (`BuildView.tsx`): hero button, title, build
  pills, Share, Details, three phase rows, Ability Order grid (`.ap-grid`, one row per ability, one chip per point). Clicking an ability icon or a point opens the in-game style ability card (`AbilityCard.tsx`: stats, effect tiles, the three upgrades with the bought/current ones lit, arrows step; a build progress slider walks the build's item buys and ability points on one souls line and applies level and item spirit power, cooldown, duration, range and charges, model in `src/abilityProgress.ts`); on phone each row is one button and the tap position picks the point. Card data comes from `abilities.json` (`fetch-data --abilities-only` refreshes it and the stat icons in `img/props/`). Imbue items start on the ability the build names (`BuildItem.imbueOn`, from the hero's top published builds: `analytics/*.imbue_targets`, `fetch-data --imbues-only`); their checkbox shows only once bought. The only top bar is the nav; no footer. The hero
  picker is a dialog (`HeroPicker.tsx`). Every number, stat, data date, validation result and
  link lives in the Details dialog (`Details.tsx`) and nowhere else; The tier list page may say "win rate"/"Phantom"; the rules below are for the build screen. `verify:browser` fails if
  banned words (%, match, win rate, README...) show on the main screen or in the share PNG, or
  if any hero x style scrolls at 1440x900 / 1920x1080. Keep `<Toaster>` and dialogs outside
  `<main className="screen">`: it is a CSS grid and extra children add a row that breaks the fit.
- UI: Tailwind v4 (`@tailwindcss/vite`) + shadcn/ui, vendored under `src/components/ui/`
  (Dialog, Button, Sonner toasts, Skeleton in use; Tabs, Collapsible, Command, Tooltip vendored but unused), themed to the
  in-game shop palette via CSS custom properties in `src/index.css` (`@theme inline` maps them
  onto the shadcn/Radix contract instead of stock neutral/indigo). Design tokens and the
  tell→fix table are in `docs/ui/DESIGN.md`.
- Deployed to GitHub Pages under `/deadlock-optimal-build-finder/` (`BASE_PATH` env at build time). Always build
  asset URLs through `img()` / `import.meta.env.BASE_URL`.

## Layout

- `src/generator/`, `src/validation/` — build scoring and panel validation. UI work must not change them.
- `src/components/` — UI. `src/export/png.ts` — canvas share image.
- `public/data/` — snapshot written by `npm run fetch-data` (~3 min, ~16 MB), games since `PATCH_SINCE` in `scripts/patch.mjs` (bump it and `PATCH_NAME` on a new patch; every window in fetch-data starts there, no per-hero overrides, `--since` earlier exits 2, each data file records its `min_unix_timestamp` and `npm run verify` fails on anything older; find patches in the Steam news feed, `ISteamNews/GetNewsForApp/v2/?appid=1422450`, because deadlock-api's `/v1/patches` lags). Long refetches: `--wait-limits` waits out the API's hourly 429s. Images and most data are not in git.
- Rank mix: a hero under the 500 item / 200 sequence Phantom+ thresholds uses all ranks with each Phantom+ game counted `TOP_GAME_WEIGHT` (4) times (`choosePopulation` in `src/generator/build.ts`, kind `weighted`).
- Pinned player (`VALIDATION_PINS` in fetch-data, Mikaels on Shiv): his patch games are saved as `pin` in `analytics/<hero>.json` by the validation step (`--analytics-only` rewrites the file without it; run `--validation-only --heroes 19` after). `src/generator/pin.ts` seeds the main build with his two-thirds items and his ability order; under 2 games the build is the stats build.
- `scripts/` — data fetch, tuning, CLI, `browser-check.mjs`, `ui-lint.mjs`.
- `screenshots/` and `plans/` are gitignored. Evidence that must be reviewed goes under `docs/`
  (`docs/ui/before/`, `docs/ui/after/`, `docs/ui/DESIGN.md`, `docs/build-board.png`).

## Conventions

- No secrets, no `.env`; the app makes no network requests after the snapshot is fetched.
- Logs: browser console only (structured JSON lines once `src/log.ts` exists).
- Keep the Deadlock shop look (teal bar, parchment board, slot-tinted tiles); no stock component-library theme.
- Gotcha: the production build's lightningcss minifier can silently drop a CSS declaration that
  equals a property's spec-default (e.g. `translate: 0;`, maybe `transform: none;`/`opacity: 1;`)
  even when it's needed to win a cascade override — it only shows up after `npm run build`, not
  in dev. Prefer a Tailwind utility class (e.g. an arbitrary-variant reset like
  `max-[899px]:translate-none`) over a raw CSS reset when you need one of these to survive
  minification.
- Gotcha: never run `git checkout <file>` to "undo a test mutation" against a file that has
  uncommitted edits — it reverts to the last _commit_, silently discarding the uncommitted work.
  Back up first (`cp file /tmp/x.bak`), mutate, check, then restore from the backup copy instead.
- Gotcha: `prettier-plugin-tailwindcss` reformats `className` template-literal strings and will
  silently swallow a leading/trailing space you add around a dynamic segment (e.g.
  `` `board-wrap fade${x ? ' stale' : ''}` `` gets the space stripped back out on the next
  `prettier --write`, so a "fix a missing space in a conditional class string" change looks
  correct until the pre-commit hook or your next format pass reverts it). Build conditional class
  lists with `['a', 'b', cond ? 'c' : null].filter(Boolean).join(' ')` instead of a template
  literal with a leading space.
- UI copy: plain words, short sentences, no stats jargon.
- Never delete a browser check to make it pass; fix it or replace it with an equivalent.

## Gotchas

- Chromium's `:focus-visible` tracks a page-wide "last input modality" — a scripted
  `element.focus()` right after a real mouse click won't show a focus ring. In Playwright,
  send a real `page.keyboard.press('Tab')` before asserting focus-ring styles.
  Tailwind's `animate-in`/`animate-out` (used by the vendored `dialog.tsx`) are CSS
  _animations_, not transitions — a `* { transition: none !important }` reduced-motion
  override won't stop them; also zero `animation-duration`/`animation-iteration-count`.
- Radix `Tabs`: a `TabsTrigger` with no matching `TabsContent` (same `value`) leaves its
  auto-generated `aria-controls` pointing at nothing — an axe `aria-valid-attr-value` critical
  violation. Render a real `TabsContent` (use `forceMount` to avoid unmount/remount behavior)
  instead of drawing the panel content outside the `Tabs` tree.
- `HTMLCanvasElement.prototype.toBlob` stubbed to throw synchronously still surfaces as a
  rejected Promise when called inside `new Promise((res, rej) => cv.toBlob(...))` — useful for
  testing the PNG-export failure path without touching `src/export/png.ts`.
- WCAG contrast: 4.5:1 for normal text, 3:1 only for "large text" (≥18.66px bold or ≥24px
  regular) — 12–13px bold does not qualify as large text, a common trap when dimming muted/
  secondary text with `opacity` instead of a darker solid color.
