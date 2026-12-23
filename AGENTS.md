# Redline: notes for coding agents

Redline is a Chrome extension (Manifest V3, TypeScript, no runtime dependencies) for reviewing a
web page like a document and handing the review to a coding agent.

Someone who gives you this repository may want it **changed to their own taste**, not only fixed.
If so, read [docs/building.md](docs/building.md) first: how the parts fit, what is safe to change,
recipes for common changes, and why Redline became what it is.

## Commands

```bash
npm install
npm run build   # typecheck + dist/ (load dist/ with "Load unpacked" in chrome://extensions)
npm test        # unit tests, fast, no browser
npm run e2e     # after a build; needs Chrome for Testing (see CONTRIBUTING.md). Five parts, side by side
```

After a rebuild, the person must reload the extension in `chrome://extensions`, then the page.

## Rules that keep it working

1. **Leave the page as you found it.** Redline's UI lives in one closed shadow root attached to
   `<html>`; highlights use `CSS.highlights`. Only `src/content/preview.ts` may change the page's
   content, and it must undo every change exactly.
2. **Items are the single source of truth.** Every tool ends in an `Item` (`src/core/types.ts`);
   rendering, the list, the preview, saving and the export all read from it.
3. **Point with quotes first.** Text targets carry the exact words and their surroundings;
   selectors and XPaths are fallbacks.
4. **`src/core/` stays free of `chrome.*` and UI**, and is unit-tested. Page and UI code goes in `src/content/`.
5. **No runtime dependencies, no new permissions** unless the person asks for them.
6. **Reviews are private.** No network requests except to the user's own bridge and a local dev
   site's own thread endpoint. Copilot suggestions, which leave the computer through the bridge, stay
   off until the person turns them on, and say what is sent.

## A public tool for a general audience

This section is for work on Redline itself, not for someone's own reshaped copy.

- **Write for someone new to it.** The README, the help page, the changelog and every message in the
  UI should make sense to a person who has never met the maintainer. Plain words, and say what it
  does for them before how it works.
- **It must work without anyone's private setup.** The bridge, tmux, messengers and review threads
  stay optional, off until set up, and explained. No private names, paths, accounts or projects in
  code, defaults, examples, tests, screenshots or commit messages.
- **Keep it opinionated.** A general audience doesn't mean a setting for every taste. Choose good
  defaults, keep it simple, and keep `docs/building.md` true so that people can reshape it.
- **Other people's work depends on it.** Don't break saved reviews, the JSON export or the thread
  format. If a break can't be avoided, say so in the changelog and raise the version to match.
- **Protect trust.** A new permission or network request needs the maintainer's agreement, and an
  update to `PRIVACY.md` in the same change.
- **Ship the whole change.** Code, tests, README, `public/help.html`, changelog and, when they show
  it, screenshots go together.
- **Don't leave finished work unreleased.** When a change is done and tested, propose a release. The
  maintainer approves each one; the steps are in [CONTRIBUTING.md](CONTRIBUTING.md#releasing).

## Before you say it is done

Run the build, the unit tests and the e2e tests, and say what you did not verify. Tests show that it
works, not that it is pleasant to use: ask the person to try it, and treat what annoys them as the
next task.
