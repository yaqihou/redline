# Contributing

Thanks for your interest in Redline! Issues and pull requests are welcome.

## Setup

```bash
npm install
npm run build      # typecheck + build into dist/
npm test           # unit tests
npm run e2e        # end-to-end tests in Chrome for Testing (after a build)
```

Load `dist/` with **Load unpacked** in `chrome://extensions` (Developer mode on). After a rebuild,
reload the extension there and then the page you review.

The end-to-end tests need Chrome for Testing (branded Chrome ignores `--load-extension`):
`npx @puppeteer/browsers install chrome@stable` installs it under `~/.cache/puppeteer/`, or set
`CHROME=/path/to/chrome`. `HEADFUL=1` shows the browser; `E2E_PORT` changes the fixture server port. The suite runs in independent parts
side by side; for one of them: `E2E_PART=threads node test/e2e/run.mjs` (`tools`, `elements`, `edit`,
`threads`, `copilot`).

## Guidelines

- **No runtime dependencies** and no UI framework: the content script is one small IIFE injected into
  arbitrary pages. Please open an issue first if a change seems to need one.
- **Never break the page.** Everything Redline shows lives in a closed shadow root or in CSS highlights;
  the in-page preview must be undone exactly. Test on `test/fixtures/` (including the strict-CSP page).
- **Pure logic goes in `src/core/`** with unit tests; DOM and UI code in `src/content/`.
- **Exports are for coding agents:** keep the Markdown precise (exact quotes, selectors, context) and
  update `test/unit/export.test.ts` when it changes.
- Update `README.md`, `public/help.html` and `docs/design.md` when behaviour changes, and add a line to
  `CHANGELOG.md` under "Unreleased".
- Screenshots: `npm run build && npm run screenshots` regenerates `public/help/*.png`.

## Releasing

1. Bump the version in `package.json` and `public/manifest.json`; move "Unreleased" in `CHANGELOG.md`.
2. `npm run package` builds and writes `release/redline-<version>.zip`.
3. Tag `v<version>` and attach the zip to a GitHub release.
