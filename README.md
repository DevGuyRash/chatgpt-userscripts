# Modular ChatGPT Userscripts

This repo hosts modular userscripts for ChatGPT and related sites.

- Multiple small userscripts instead of one monolith.
- Shared library bundled to a single global `GMU` via esbuild.
- Each `.user.js` file is just metadata + `@require` for shared lib and its own script bundle.

## Scripts layout

```text
src/
  lib/        # shared modules -> dist/lib/gmu.js (IIFE global: GMU)
  scripts/    # one folder per userscript
    example/
      meta.base.json
      main.ts
```

## Commands

```bash
npm run dev   # build + serve, local update URLs for Tampermonkey/Violentmonkey
npm run build # one-shot build to dist/ + release/
```

Point Tampermonkey/Violentmonkey at `http://127.0.0.1:5173/userscripts/<id>.user.js` during development.

### Codeblock Tools browser regression tests (optional)

`codeblock-tools.js` is a standalone userscript. The browser tests load it and its pinned `@require` assets locally, without hitting ChatGPT or changing an installed script. They are separate from `npm test`.

```bash
npm install --no-save --package-lock=false playwright @highlightjs/cdn-assets@11.9.0 diff@8.0.2
npx playwright install chromium
node --test tests/codeblock-find.browser.mjs
```

Set `CHROMIUM_PATH` to use an existing Chromium executable or `CODEBLOCK_SCRIPT` to test a different copy of the userscript.
