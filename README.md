# @surea11y/cypress

A Cypress binding for [`@surea11y/core`](https://github.com/SureA11y/core) — scans a real, already-rendered page for accessibility issues using surea11y's DOM-rules engine.

## Install

```bash
npm install @surea11y/core @surea11y/cypress cypress
```

`@surea11y/core` 1.18.0 or later, the engine, is a peer dependency: list it in your own `package.json`, as the line above does. The binding scans with the core your project installs, the same copy that writes a SARIF log or an HTML report (`@surea11y/core/sarif`, `/report`), reads the rule catalogue or keeps a baseline, so whatever you do with core directly reads results with the core that produced them. npm and pnpm install it if you leave it out; Yarn only warns, and the binding then can't load it. A linked checkout (`file:../core`) or a fork is used as installed, with no `overrides` entry.

**Upgrading from 1.x:** 1.x brought its own core as a regular dependency, and a package manager could keep that copy at an older version than your project's and scan with it. If your `package.json` already lists `@surea11y/core`, as the install line has always said, 2.0 needs no change; an `overrides` entry for core can go.

`cypress` is a `peerDependencies` entry — consumers need their own Cypress install for the types/runtime to resolve, same as they already do to write any Cypress spec in the first place.

```bash
npm test
```

## Usage

```js
// cypress/e2e/my-page.cy.js
const { A11yCoreBuilder } = require('@surea11y/cypress');

it('has no accessibility violations', () => {
  cy.visit('https://example.com/');

  new A11yCoreBuilder()
    .include('#main')            // optional -- call multiple times for multi-region scans
    .exclude('.cookie-banner')    // optional
    .withWcag('2.2', 'AA')         // the rules for WCAG 2.2's A and AA criteria
    .disableRules(['meta-refresh-no-exceptions'])
    .options({ contrast: { mode: 'auditorAssist' } })
    .analyze()
    .then((results) => {
      const fails = results.checksResults.filter((r) => r.outcome === 'fail');
      expect(fails).to.have.length(0);
    });
});
```

`results` is `@surea11y/core`'s own native result shape (and `results.engine.version` says which core release produced it, for example `"1.14.0"`; from 1.7.0 this package needs core 1.18.0 or later, from 1.6.0 it needed 1.15.0 or later, from 1.5.0 it needed 1.14.0 or later, and from 1.4.0 1.12.0 or later, see [What changes with `@surea11y/core` 1.16 to 1.18](#what-changes-with-surea11ycore-116-to-118), [What changes with `@surea11y/core` 1.15](#what-changes-with-surea11ycore-115), [What changes with `@surea11y/core` 1.14](#what-changes-with-surea11ycore-114) and [What changes with `@surea11y/core` 1.12](#what-changes-with-surea11ycore-112)) — see [`OUTPUT_SCHEMA.md`](https://github.com/SureA11y/core/blob/main/docs/OUTPUT_SCHEMA.md) — not the `violations`/`passes`/`incomplete`/`inapplicable` shape used by other popular accessibility testing tools for Cypress. The builder's *method names* are modeled on common conventions in this space for migration familiarity; the richer result schema is kept as-is.

**No `{ page }`/`{ browser }`/`{ driver }` constructor argument**, unlike most driver-based bindings — there's no such handle in Cypress. `cy` is ambient in every spec file and *is* the driver; `A11yCoreBuilder` calls `cy.window()` itself inside `analyze()`.

**The app under test is scanned as the page.** Cypress shows it in an iframe of its runner, and core reads a document shown in a frame as no page of its own, so the rules about the page (its title and language, a viewport that blocks zoom, its main landmark) would all be `notApplicable`. `analyze()` passes `engineOptions.topLevelDocument: true` for it (`@surea11y/core` 1.15 and later), so they judge it as the page it is; the frames inside it are still read as frames. A core that doesn't know the option scans as before, and a `topLevelDocument` you set with `.options()` is kept.

### `analyze()` returns a Cypress chainable — never `await` it

```js
// Right:
new A11yCoreBuilder().analyze().then((results) => { /* ... */ });

// Wrong -- cy.* commands are queued, not Promises; mixing async/await with
// them breaks Cypress's retry/ordering guarantees:
const results = await new A11yCoreBuilder().analyze(); // don't do this
```

`cy.*` calls return chainables, not Promises, and Cypress explicitly warns against mixing `async`/`await` with them — so `analyze()` ends its internal chain with `cy.window().then(...)` and returns that chainable directly rather than being an `async` method.

Also see `examples/basic-scan.cy.js` for a runnable scan-and-log spec (`npm run example -- --env SCAN_URL=https://example.com/`), `examples/e2e-test-example.cy.js` for the accessibility-gate pattern below (`npm run example:e2e`), and `examples/scan-with-pack.cy.js` for a scan against a pack (`npm run example:pack`).

`.include(selector)` scopes the scan to the elements it matches. A selector that matches no element scans nothing: every rule reports `notApplicable`, `results.contextMatch` says the scope was not found (`{ elementCount: 0, unmatchedSelectors: ['#main'] }`), and the Command Log shows a `surea11y scan gap` entry (see below). With several `.include()` calls, one that matches nothing is named there while the others are scanned. Before `@surea11y/core` 1.10.0 such a scope silently fell back to the whole page.

`.withWcag(version, level)` selects by conformance target: `.withWcag('2.2', 'AA')` runs the rules for WCAG 2.2's Level A and AA criteria, by the level each criterion has in that version (4.1.1 Parsing, which 2.2 removed, is part of a `'2.1'` target and not of a `'2.2'` one). `.withBestPractices()` adds the rules that name no WCAG criterion, such as `region` and `heading-order`; on its own it runs only those. `.withRules()` and `.withTags()` add to a target's rules, and the disable methods apply after. The level is read in any case (`'aa'` is `'AA'`). A version other than `'2.0'`, `'2.1'` or `'2.2'`, or a level other than A, AA or AAA, throws a `TypeError` with `code: 'INVALID_RUN_ONLY'` at the call. Both need `@surea11y/core` 1.11 or later.

`.withTags()`/`.disableRules()` have counterparts: `.withRules([...])` (only run these specific rule IDs) and `.disableTags([...])` (never run rules carrying any of these tags). All four compose the same way similar allow/deny-list options do in other accessibility testing tools, with one non-obvious rule worth knowing: a "disable" always wins over a "with" on the same ID/tag, and combining `.withRules()` **and** `.withTags()` together requires a rule to satisfy *both* (`@surea11y/core`'s default `includeMode: 'and'` — see [`ENGINE_OPTIONS.md`](https://github.com/SureA11y/core/blob/main/docs/ENGINE_OPTIONS.md)), not either one, unless you ask for that with `.includeMode('or')` (below).

`.includeMode(mode)` decides how `.withRules()` and `.withTags()` combine when both are given: `'and'`, the default, runs only the rules that match both, and `'or'` runs those that match either. That's what lets a scan say "this area, plus these checks". A team that owns a design system's form components, say, can run every rule about forms and the contrast check too, in one scan:

```js
new A11yCoreBuilder()
  .withTags('forms')
  .withRules('contrast-computable')
  .includeMode('or')             // every forms rule, plus the contrast check
  .analyze()
  .then((results) => { /* ... */ });
```

Without `.includeMode('or')`, the same lines run no rule at all, since `contrast-computable` isn't tagged `forms`, and a scan of no rules looks clean. The same goes for a WCAG level tag beside a best practice: `.withTags('wcag2a').withRules('region')` runs nothing, and with `'or'` runs the `wcag2a` rules plus `region`. On its own, with no other selection, it changes nothing. A value other than `'and'` or `'or'` throws a `TypeError` with `code: 'INVALID_RUN_ONLY'` at the call. A `.withWcag()` target doesn't need it: its rules are always added to what tags and rules select.

`.wcagLevel(level)` sets the WCAG level of the criteria a scan reports, without changing which rules run: criteria above it are left out of `results.rulesResults`, while every selected rule still runs and reports in `results.checksResults`. It's what lets a scan that names a few checks say it is meant as WCAG AA. A team that gates each pull request on colour contrast alone, say, runs one check, which covers both 1.4.3 (AA) and 1.4.6 (AAA):

```js
new A11yCoreBuilder()
  .withRules('contrast-computable')
  .wcagLevel('AA')               // report 1.4.3, not the AAA 1.4.6
  .analyze()
  .then((results) => { /* ... */ });
```

Without `.wcagLevel('AA')`, that scan reports 1.4.6 as well, so a site that meets AA can show a failing AAA criterion it never aimed for. With it, the scan reports 1.4.3 alone, and `results.engine.wcagLevel` says `'AA'`. A `.withWcag()` target already implies its level; `.wcagLevel()` is for selections that don't, and wins when both are given, as it does over a level given through `.options()`. `'A'`, `'AA'` or `'AAA'` in any case is accepted. Anything else throws a `TypeError` with `code: 'INVALID_ENGINE_OPTIONS'` at the call, and `null` clears it. Needs `@surea11y/core` 1.12.0 or later.

`.plannedChecks()` and `.plannedCriteria()` say what a scan *will* check before you run it: the rules it runs (entries with `ruleId`) and the criteria it reports in `rulesResults` (entries with `id`), from core's catalog with the same selection and options. The catalog is read in Node, so they go through `@surea11y/cypress/plugin` (register it as [for packs](#scanning-with-packs-standards-checklists-and-your-own-rules)) and return a chainable, like `.analyze()`. Use them to record what a run covered, or to catch a selection that runs nothing, which would otherwise look like a clean scan:

```js
const builder = new A11yCoreBuilder().withTags('forms').withRules('contrast-computable');
builder.plannedChecks().then((checks) => {
  expect(checks, 'This selection runs no rule. Did you mean .includeMode("or")?').not.to.be.empty;
});
builder.analyze().then((results) => { /* ... */ });
```

Packs named in `.withPacks()` and custom rules, live functions included, count as they do in the scan.

`.exclude(selector)` above excludes globally. Pass a second argument to scope it to specific rule IDs instead: `.exclude('.mat-select', { rules: ['aria-required-children'] })` skips `.mat-select` for that rule only — every other rule still sees it. Global and rule-scoped `.exclude()` calls compose freely.

### Errors for input the engine can't use

Since `@surea11y/core` 1.10.0 the scan fails, instead of quietly running every rule or none, when it is given something it can't use. The error carries a `code`:

- `INVALID_RUN_ONLY`: none of the rule IDs given to `.withRules()`, or none of the tags given to `.withTags()`, is one the engine knows (a typo such as `'wcag2.2aa'` for `'wcag22aa'`). An unknown value beside known ones is ignored with a `console.warn`. `.withTags()`/`.disableTags()`/`.withRules()`/`.disableRules()` also throw a `TypeError` with this code at the call itself for anything but a non-empty string or an array of them (an `undefined` from a missing config value, say).
- `INVALID_CONTEXT_SELECTOR`: an `.include()` selector the browser can't parse; the error's `selector` names it.
- `INVALID_ENGINE_OPTIONS` (core 1.11 and later): with `.options({ strictOptions: true })`, an option the engine doesn't read or a value it can't use. The message names each, with the closest known option (`lcoale`: did you mean `locale`?). Without `strictOptions`, a likely typo is only warned about in the page's console.
- `PAGE_BUILTINS_BROKEN` (core 1.11 and later): the page's own scripts broke a JavaScript built-in the engine relies on (`Array.prototype.filter`, `Map`, `JSON.stringify`, ...), so no result it gave could be trusted. The message names each one.

The scan runs in the application's own window, and Cypress fails the test with the engine's error object as thrown, `code` included, so `cy.on('fail', (err) => err.code)` can tell them apart.

**Create one builder per scan.** `A11yCoreBuilder` is a mutable object with no reset between `.analyze()` calls — `include()`/`exclude()`/`withRules()`/`disableRules()`/`withTags()`/`disableTags()`/`options()`/`withCustomRules()`/`withPacks()` all push onto or merge into internal state that persists for the instance's lifetime. Calling one of them again before a second `.analyze()` call *accumulates* on top of the first scan's scope rather than replacing it (this is exactly what makes "call `.include()` several times for one scan," above, work — the same accumulation just also applies across separate scans if you reuse an instance). `.reportOnly()`/`.frames()`/`.elementRef()`/`.screenshots()`/`.withWcag()`/`.withBestPractices()`/`.includeMode()`/`.wcagLevel()` are the exception: each call replaces the previous value instead of merging with it.

### Using it as an E2E accessibility gate

```js
const { A11yCoreBuilder, formatFailures, getScanGaps } = require('@surea11y/cypress');

it('has no accessibility violations', () => {
  cy.visit('https://example.com/');

  new A11yCoreBuilder().include('#main').reportOnly(['fail']).analyze().then((results) => {
    expect(results.checksResults.length, formatFailures(results)).to.equal(0);
    // A scope that matched nothing scans nothing and finds nothing: make
    // that fail the gate too, not pass it.
    expect(getScanGaps(results), formatFailures(results)).to.be.empty;
  });
});
```

`getScanGaps(result)` lists what one scan result says it left out, which its `checksResults` alone would pass over as clean: `{ kind: 'context-not-found' }` when the `.include()` scope matched no element, `'context-partly-not-found'` when some of several did not, one `'custom-rule-skipped'` (with `rule: { id, reason }`) per custom rule the engine did not run (a custom rule you excluded yourself with `.disableRules()` is listed in `skippedCustomRules` with `excluded: true`, and isn't a gap), one `'pack-skipped'` (with `pack: { name, reason }`, from `results.skippedPacks`) per pack the page did not run (see [Scanning with packs](#scanning-with-packs-standards-checklists-and-your-own-rules)), and, with `@surea11y/core` 1.15 and `@surea11y/binding-base` 1.7.0, one `'profile-not-run'` (with `profile: { name, reason }`, from `results.engine.profilesNotRun`) per profile a scan of several did not run, and, with `@surea11y/core` 1.18.0 and `@surea11y/binding-base` 1.8.0, one `'scan-incomplete'` (with `incomplete: { reason, timeBudgetMs, rules }`) when the scan's time budget (`.options({ timeBudgetMs })`) ran out before every rule had started. The style sheets fetched before the scan count against the budget: fetching may take half of it, the scan gets what is left, and a sheet given up on is named in `incomplete.styleSheetsNotRead`. Each has a `message`. For a `.frames(true)` scan, call it on `topFrame` and on each scanned frame.

`getScanNotes(result)` says how the page was scanned, which a gap doesn't cover, and nothing was left out: `'forced-colors'` when the page was shown in [forced colors](#forced-colors), `'internals-hook'` when the scan asked about web components it could have read with the [internals hook](#web-components-the-internals-hook), and `'listener-hook'` or `'live-region-hook'` when findings that the [listener hook](#click-handlers-added-from-script-the-listener-hook) or the [live-region hook](#live-regions-the-live-region-hook-and-announcements) would have decided were judged without it (with `findingCount` and the `rules`). Which findings those are is core's `HOOK_REASON_CODES`, which this package's `getScanNotes()` reads from `@surea11y/core/how-to-check` in the spec's bundle; pass `{ hookReasonCodes }` to use others. The Command Log shows each hook note once per scan (see [below](#command-log-entries-automatically)).

### Failing only on serious problems

Every rule result has a severity: `critical`, `serious`, `moderate` or `minor` (a profile can set its own). To start by blocking on serious problems while the rest are still reported, gate on `getGatingFailures(results, { failOnSeverity })` (`@surea11y/binding-base` 1.6.0 and later): the failing rules at that level or above, the same ones `surea11y scan --fail-on-severity` counts for the page. `formatFailures()` takes the same option and still lists the failures below the level, marked as ones that don't fail the test.

```js
import { A11yCoreBuilder, formatFailures, getGatingFailures } from '@surea11y/cypress';

new A11yCoreBuilder().analyze().then((results) => {
  const gate = { failOnSeverity: 'serious' };
  expect(getGatingFailures(results, gate), formatFailures(results, gate)).to.deep.equal([]);
});
```

`fail` keeps its meaning, a definite violation; the level only picks which failures stop the test, and every failure stays in `results`. A level that isn't one of the four throws a `TypeError`. `SEVERITIES` lists them, least to most severe.

### Readable console/CI output on failure

A bare length/equality assertion alone gets you a *working* gate, but the failure message is a raw, deeply-nested object diff. `formatFailures(results)` turns that into a short, scannable block (one entry per occurrence, numbered, with rule ID/severity/location/hint) that you hand to Chai's own failure-message parameter, as above. Each occurrence is read by its own outcome, and the list follows the order a review takes: failures first, then the [questions](#findings-that-need-review-leans-and-how-to-check) that likely fail, those that likely pass, and those only a person can answer. Given the whole result, it then lists what the scan left out and ends with the `@surea11y/core` release that produced the result, for a bug report to quote. A real failure then prints:

```
AssertionError: 1) button-name-present (critical): This button has no accessible name.
   at #main > button
   Give the button visible text, or name it with aria-label, so screen reader users know what it does.
   Severity critical: The button has no name, so a screen reader user can't tell what it does before pressing it, and speech input users can't call it by name.
2) img-alt-present (serious): This <img> has no alt attribute.
   at #main > img
   Add an alt attribute that says what the image shows, or alt="" if the image is purely decorative.
   Severity serious: A screen reader user gets no text for what the image shows, so its content is lost to them unless nearby text says the same.

Part of the scan scope was not scanned: no element matched "#sidebar".

Scanned with @surea11y/core 1.20.0.: expected 2 to equal 0
```

Before the version line, it also prints the result's notes (`getScanNotes()`), such as a page shown in forced colors, or findings the listener or live-region hook would have decided. Like `getScanNotes()`, it reads core's `HOOK_REASON_CODES` from `@surea11y/core/how-to-check` in the spec's bundle; pass `{ hookReasonCodes }` to use others.

An occurrence inside a shadow tree is located through its shadow hosts, as `#card >>> img`; `formatOccurrenceLocation(occurrence)` gives that same text for a message of your own. It is for a person to read, not a selector `document.querySelector()` takes.

`formatFailures(results.checksResults)` still works and prints just the findings. It throws a `TypeError` for the `{ topFrame, frames }` of a `.frames(true)` scan: format `results.topFrame` and each frame on its own.

Deliberately a plain function, not a custom Cypress/Chai assertion — no dependency on any particular assertion library. Defaults to the `fail`/`cantTell` outcomes, the ones that report something found (a `notApplicable` rule may carry one occurrence saying why it had nothing to judge, which is not a finding); pass `{ outcomes: [...] }` to narrow further, by outcome or by review group (`'leanFail'`, `'leanPass'`, `'open'`), and `{ howToCheck: true }` to list each question's steps (see [below](#findings-that-need-review-leans-and-how-to-check)). An outcome it doesn't know throws a `TypeError`. A thrown rule (`occurrences: []`, `error` set — see [`OUTPUT_SCHEMA.md`](https://github.com/SureA11y/core/blob/main/docs/OUTPUT_SCHEMA.md)) is still surfaced using its `error` message rather than silently dropped.

### Command Log entries, automatically

Every `.analyze()` call also writes straight to the Cypress Command Log, with no opt-in needed: one entry per fail/cantTell rule, plus a trailing summary, and one entry per thing the scan left out, e.g.

```
surea11y error!  button-name-present (critical): on 1 Node
surea11y error!  img-alt-present (serious): on 1 Node
surea11y violation summary   2 accessibility issues were detected
surea11y scan gap   Part of the scan scope was not scanned: no element matched "#sidebar".
surea11y scan note  1 custom element was asked about because the scan could not read the name or states ...
surea11y scan note  1 finding (click-handler-keyboard-operable) was judged without seeing the listeners ...
```

Click any `surea11y error!` row to highlight the flagged element(s) in the app preview (`$el`, each occurrence looked up in the scanned document, through its shadow hosts when it is inside a shadow tree), and its `consoleProps` (open the browser DevTools console after clicking the row) prints the full check object — `ruleId`/`severity`/`occurrences`/etc.

This gives failing scans a readable, per-rule Command Log trace, rather than a bare `window`/`then` step. Entries are named `'surea11y error!'`/`'surea11y violation summary'` — distinguishable from similarly-named entries other accessibility plugins produce at a glance when multiple specs run in the same suite, while staying visually parallel enough to read as the same kind of thing.

A `surea11y scan gap` entry (its `consoleProps` is the gap, as `getScanGaps()` returns it) appears when the `.include()` scope, or part of it, matched no element, or a custom rule or a pack did not run. Without it, a scan that scanned nothing would log nothing, like a clean one. A `surea11y scan note` entry (its `consoleProps` is the note, as `getScanNotes()` returns it) appears once per scan for each hook that would have changed what the scan found: when it asked about web components it could have read with the [internals hook](#web-components-the-internals-hook), and when findings the [listener hook](#click-handlers-added-from-script-the-listener-hook) or the [live-region hook](#live-regions-the-live-region-hook-and-announcements) would have decided were judged without it.

Purely additive to the Command Log — it never touches the value `.analyze()` resolves to, so it can't change any assertion's pass/fail outcome, and there's nothing to configure or disable. Combines with `.frames(true)`: each sub-frame's own findings are logged separately, scoped to that frame's own document (not the top page's).

The driver-based bindings also print each scan gap with `console.warn`, and take a `.logger(fn)` to send those lines elsewhere. This binding prints none, since the Command Log entry above already shows each gap in the runner, so `.logger()` changes nothing here. To act on gaps in a test, read `getScanGaps(results)`.

Only Cypress gets this — see "Relationship to the sibling bindings" below for why.

### Scanning every frame, including same-origin iframes

```js
new A11yCoreBuilder().frames(true).analyze().then((results) => {
  console.log(results.topFrame.checksResults.filter((r) => r.outcome === 'fail'));   // the top-level page
  for (const frame of results.frames) {
    console.log(frame.checksResults.filter((r) => r.outcome === 'fail'));            // each sub-frame, same result shape
  }
});
```

`.frames(true)` recurses into every same-origin `<iframe>` reachable from the top window — including nested iframes (a child's own children) — and flattens them into one `frames` array, verified against a real top→child→grandchild fixture (see `tests/builder.cy.js`).

Each frame is read as `@surea11y/core`'s own `runa11yCoreAcrossFrames` reads it (with `@surea11y/binding-base` 1.7.0 and later). A frame the page doesn't show, one in `.exclude()`d content or, on the top page, outside the `.include()` scope, one that shows nothing, and one behind an open modal dialog are left out, with the frames inside them. A frame under `aria-hidden="true"` is scanned with `engineOptions.embeddedAriaHidden`, and one under `[inert]` with `engineOptions.embeddedInert` (`@surea11y/core` 1.15 and later), and so are the frames inside them. `<frame>` elements and frames in open shadow roots are found too, read through their hosts; `.options({ includeShadowDom: false })` leaves those out. With an older binding-base, every same-origin `<iframe>` in each document is scanned.

`.include()` scopes the top frame only: each sub-frame is scanned whole (its result has `contextSelector: null`), as `@surea11y/core`'s own `runa11yCoreAcrossFrames` does. A frame's document rarely has the elements the top page's selectors name, and since core 1.10.0 a selector that matches nothing scans nothing. `.exclude()` still applies in every frame. An engine error (above) fails the scan from the top frame, before any sub-frame is scanned.

`@surea11y/core`'s reporters take this result as it is (core 1.11.1 and later): `renderSarifReport(results)`, `renderJunitReport(results)`, `renderHtmlReport(results)` and the baseline functions report every frame's findings, and a frame that couldn't be scanned as not scanned, so it never reads as a pass. Run them in Node, from a task, since a spec runs in the browser and the SARIF reporter uses Node's `crypto`:

```js
// cypress.config.js, in setupNodeEvents(on, config)
const fs = require('node:fs');
const { renderSarifReport } = require('@surea11y/core/sarif');
on('task', {
  writeSarif({ file, results }) {
    fs.writeFileSync(file, renderSarifReport(results));
    return null;
  }
});
```

```js
// a spec
new A11yCoreBuilder().frames(true).analyze().then((results) => {
  cy.task('writeSarif', { file: 'a11y.sarif', results });
});
```

A task's argument is serialized on its way to Node, so leave out `.elementRef(true)` for a result sent there: each `element` would arrive as `{}`.

**Genuinely cross-origin iframes are a real, honest limitation here — unlike driver-based bindings that operate outside the browser's same-origin policy (e.g. via CDP/WebDriver).** Cypress spec code runs as ordinary in-page JavaScript and is fully subject to the same-origin policy: reading a cross-origin iframe's `contentWindow.document` throws a real `SecurityError`, confirmed empirically against `https://example.org/` embedded in an unrelated-origin fixture. There is no escape hatch for this today — `cy.origin()` switches Cypress's entire primary browsing context to a different origin for a whole callback block (built for OAuth-redirect-style flows), it does not grant access into an already-loaded cross-origin iframe nested inside the *current* page. A cross-origin sub-frame shows up in `results.frames` as `{ url, error }` instead of aborting the whole scan.

### Trimming the result to just violations

```js
new A11yCoreBuilder().reportOnly(['fail', 'cantTell']).analyze().then((results) => {
  console.log(results.checksResults); // only fail/cantTell entries, pass/notApplicable dropped
});
```

By default `analyze()` returns every rule's outcome, including `pass`/`notApplicable` — `@surea11y/core`'s own deliberate "not a violations-only list" design (see [`OUTPUT_SCHEMA.md`](https://github.com/SureA11y/core/blob/main/docs/OUTPUT_SCHEMA.md)). Valid outcome values are `'pass'`, `'fail'`, `'cantTell'`, `'notApplicable'`. Pure binding-layer filtering — the engine itself still computes every rule. Combines with `.frames(true)`: the filter is applied to `results.topFrame` and each entry of `results.frames` independently.

A result trimmed this way is no longer the whole scan to `@surea11y/core`'s reporters: JUnit counts one test per rule it finds, and EARL makes one assertion per rule. To keep a result small and still hand it to them, ask the engine for a compact one instead, with `.options({ output: { detail: 'findings' } })`: a rule that passed or did not apply keeps only its outcome, and every reporter reads it as the full result. An almost empty page's result goes from about 238 KB to 83 KB.


### A gate that fails only on fails

For a check that fails a build on any `fail` and nothing else, `.failGate()` leaves out the built-in rules `@surea11y/core` documents as never failing. The fails are the same, and the scan takes less time:

```js
new A11yCoreBuilder().failGate().reportOnly(['fail']).analyze().then((results) => {
  expect(results.checksResults).to.have.length(0);
});
```

The plugin works the list out in Node, from the scan's options and the packs given to `.withPacks()`, so register `@surea11y/cypress/plugin` in `setupNodeEvents`; without it, the scan runs every rule. Rules named with `.withRules()` still run, and the rules a pack or a custom rule changes are kept. `.plannedChecks()` lists what such a scan runs. Use it only for such a gate: the criteria the left-out rules check read as not evaluated in `rulesResults`, and their `cantTell` findings are gone. It needs `@surea11y/core` 1.19 or later; with an older core, or a pack named only by string in `.options({ packs })`, the scan runs every rule.

### Getting a live element, not just a selector string

```js
new A11yCoreBuilder().elementRef(true).analyze().then((results) => {
  const [failing] = results.checksResults.filter((r) => r.outcome === 'fail');
  cy.wrap(failing.occurrences[0].element).click();
});
```

Unlike driver-based bindings (which hand back a driver-native `ElementHandle`/`WebElement`), Cypress has no such object of its own — its idiom is wrapping a raw DOM element with `cy.wrap(el)` to get a chainable back. `.elementRef(true)` resolves each occurrence to the AUT's own live `Element` (`occurrence.element`, a plain DOM `Element`, not a Cypress chainable) by looking its `selector` up in the scanned document, through its `shadowHostSelectors` first when it is inside a shadow tree, and you `cy.wrap()` it yourself when you need one. Combines with `.frames(true)`: each frame's occurrences resolve against that frame's own document. Not every occurrence has one target element — a page-wide finding can carry `selector: ""`, in which case `occurrence.element` is `null`.

### A picture of each failing element

Opt in with `.screenshots()`, and each occurrence the scan flags gets a `screenshot` field. It holds a PNG of the element, with a box drawn around it, that `cy.screenshot()` saved under Cypress's screenshots folder, or the reason there is none:

```js
new A11yCoreBuilder()
  .screenshots({ padding: 16 })
  .analyze()
  .then((results) => {
    const [first] = results.checksResults.filter((r) => r.outcome === 'fail');
    first.occurrences[0].screenshot;
    // { path: '.../cypress/screenshots/a11y.cy.js/surea11y/element-3f9a1c07.png', box: { x: 16, y: 16, width: 120, height: 40 } }
  });
```

| Option | Default | |
|---|---|---|
| `dir` | `surea11y` | The folder under Cypress's screenshots folder (`screenshotsFolder`, per spec) the pictures go in. |
| `outcomes` | `['fail']` | Which occurrences to picture. For contrast, `['fail', 'cantTell']` shows the background the engine couldn't judge. |
| `padding` | `0` | CSS pixels of context around the element. |
| `highlight` | `true` | Draw a box around the element, over the page; the element itself is never restyled. |
| `max` | `50` | At most this many pictures per scan, frames included. An element's picture in a state comes with its picture and doesn't count apart. |
| `states` | `true` | Also picture a finding made in a state the rule put the page in, in that state (below). |

- **One picture per element.** Several rules can flag the same element. It's pictured once, and each of their occurrences carries the same `screenshot`. A file is named after where the element is, as `element-<hash>.png`, and is overwritten on the next run, so it keeps its name. `formatFailures()` names it under each finding (`   screenshot: …/element-3f9a1c07.png`).
- **`path` is the file Cypress wrote.** There is no `buffer`, as in the other bindings: a spec runs in the browser. Read a picture in Node through a `cy.task()` if you need its bytes.
- **`box`** is where the element shows in the picture, in CSS pixels; the PNG is larger by the device pixel ratio. `cropped: true` says only part of it shows, as for an element taller than the viewport, which is pictured from its top-left corner.
- **No picture, and why.** `{ skipped }` with:
  - `'no-element'`: no selector, or nothing matches it any more;
  - `'page-level'`: a finding about the whole page, on `<html>`, `<head>` or `<body>`;
  - `'not-rendered'`: such as `display: none`;
  - `'zero-size'`;
  - `'off-screen'`: such as `left: -9999px`;
  - `'max-reached'`;
  - `'capture-failed'`, with the `error`: something on the page went wrong, such as an `<iframe>` that is gone.
- **A picture in the state the finding was made in.** `text-spacing-content-loss` measures with the WCAG 1.4.12 text spacing applied and takes it off before the browser paints, so the picture of the page as it is shows the text fitting in the box that, with the spacing, cuts it off. Such a finding (core's `data.details.evidenceState`, `'text-spacing'`) also gets `stateScreenshots: [{ state: 'text-spacing', path, box }]`, the element pictured with the spacing applied, as `element-<hash>--text-spacing.png` beside its first picture. The spacing is core's own `evidenceState()`, the style sheet the rule measured with, and is taken off again afterwards. A state the page kept out says `{ state, skipped: 'state-not-applied' }`; `'state-unavailable'` means the installed core can't apply it. `formatFailures()` names the file as `   screenshot (text-spacing): …`. Needs `@surea11y/core` 1.15.0 and `@surea11y/binding-base` 1.7.0; with older ones there is no such field.
- **The page is put back.** Each element is scrolled into view for its picture. Afterwards every scroll position is restored and the box removed. Something drawn over the element, such as a sticky header, shows as it does on screen.
- **Frames.** With `.frames(true)`, an element in a same-origin `<iframe>` is pictured on the page as it shows there. Cross-origin frames aren't scanned in Cypress (see [Scanning every frame](#scanning-every-frame-including-same-origin-iframes)).
- **Off by default.** Pictures of real pages can hold personal data, and they end up as CI artifacts.

Each picture is a `cy.screenshot({ capture: 'viewport', clip })` of the element's box, taken right after the scan, before `.reportOnly()` trims the result. `.screenshots()` combines with `.elementRef(true)`. Unlike the other bindings, a `cy.screenshot()` that fails fails the test, as any Cypress command does, and does so before the page is put back. Focus, hover, animations or content that loads late can still differ from what the scan saw. An option it can't use throws a `TypeError` with `code: 'INVALID_ENGINE_OPTIONS'` at the call, and so does `.analyze()` with `options({ output: { includeSelector: false } })`, since each element is found by its selector.

### Findings that need review: leans and how to check

A `cantTell` is a question for a person: the engine couldn't prove the answer from the page. With `@surea11y/core` 1.14, a question says more:

- **Which way it leans.** Where the page's evidence points one way, the occurrence has a `lean`: `toward` (`'fail'` or `'pass'`), `why`, and sometimes a `caution` saying what could make it wrong. A heading that only says "Heading" leans fail; `aria-checked` on a native checkbox leans pass. A lean counted against the W3C ACT test cases on five cases or more also says how often it was right (`measured`). The outcome stays `cantTell` either way. See core's [`LEANS.md`](https://github.com/SureA11y/core/blob/main/docs/LEANS.md).
- **How to check it.** Each question of a core rule carries `howToCheck`: `steps` starting from the element it names, and what a person sees if it passes (`passWhen`) or fails (`failWhen`), in the scan's locale. The engine in the page leaves them out, and core reads them from its files in Node, so `.analyze()` asks [`@surea11y/cypress/plugin`](#scanning-with-packs-standards-checklists-and-your-own-rules) for them, through `cy.task`, after the scan, with the steps of your packs' rules too.

The steps need the plugin registered in `setupNodeEvents`, **and the config it returns returned from there**:

```js
// cypress.config.js
setupNodeEvents(on, config) {
  return surea11y(on, config);
}
```

That config tells the spec the plugin is there (a spec can't ask whether a task is registered, and one that isn't fails the test). Without it, `.analyze()` sends no task and its result has no steps, as before; nothing fails. A scan with `.withPacks()` gets them either way, since its packs came from the plugin. One task carries every frame's questions, without the `element`s of `.elementRef(true)`, which stay on the result. If another plugin also returns a config, return one object with both.

`formatFailures()` shows both: each question says beside its severity whether it likely fails, likely passes or needs review, then why, the caution, and with `{ howToCheck: true }` the steps:

```
2) heading-quality (moderate, likely fails): This heading's accessible name ("Heading") is a placeholder rather than a description of the content it introduces.
   at html > body > main > h2
   Rewrite the heading so it names the topic or purpose of the content that follows it.
   Severity moderate: Screen reader users moving by headings can't tell what the section holds from its heading, and must read into it to find out.
   Why it likely fails: The heading is text a template leaves in place, which describes no content.
   Caution: A design-system or documentation page can show such a heading as a sample.
   How to check:
     1. Find the heading the report names and read its text.
     ...
```

To gate a test on the questions that likely fail as well as the failures, use `@surea11y/core`'s `leaningFailures(results)`, which runs in the spec and works on this binding's results (a `.frames(true)` result included). It leaves out the rules whose criteria are outside the scan's target, and with `{ wcagOnly: true }` the best-practice rules too:

```js
const { leaningFailures } = require('@surea11y/core');

new A11yCoreBuilder().analyze().then((results) => {
  const failures = results.checksResults.filter((r) => r.outcome === 'fail');
  expect(
    failures.length + leaningFailures(results).length,
    formatFailures(results, { outcomes: ['fail', 'leanFail'] })
  ).to.equal(0);
});
```

Don't trim such a result with `.reportOnly(['fail'])` first: it drops the `cantTell` rules, and their leans with them. `.reportOnly()` filters whole rules by their outcome, while a rule's occurrences can sit in different tiers (`occurrenceOutcome`), which `formatFailures()` reads one by one. For CI reports, core's `renderJunitReport(results, { leanFailAs: 'failure' })` and `renderSarifReport(results, { leanFailAs: 'error' })` gate on the same findings, and both carry the steps; run them in Node, from a task, [as above](#scanning-every-frame-including-same-origin-iframes).

### Web components: the internals hook

Many web components keep their `ElementInternals` in a private field and name themselves, set their states or give themselves a role through it:

```js
class SubscribeCheckbox extends HTMLElement {
  #internals = this.attachInternals();
  constructor() {
    super();
    this.#internals.ariaLabel = 'Subscribe';
    this.#internals.ariaChecked = 'false';
  }
}
```

The browser exposes that name, but no page script can read it back, so by default the scan asks about such a component (`cantTell`) instead of judging it. A component that's a `switch` only through `this.#internals.role` isn't even asked about: the scan doesn't see its role, so it isn't checked at all.

`installInternalsHook()` installs `@surea11y/core`'s opt-in hook, which records each component's internals for the scan to read. It has to run before the app's scripts. Call it once in your support file, and every visit from then on gets it, through Cypress's `window:before:load`:

```js
// cypress/support/e2e.js
import { installInternalsHook } from '@surea11y/cypress';

installInternalsHook();
```

Or for one visit, as `onBeforeLoad`:

```js
cy.visit('/settings', { onBeforeLoad: installInternalsHook });
new A11yCoreBuilder().analyze().then((results) => {
  expect(results.engine.environment.internalsHook).to.equal('early'); // the hook ran before the app's scripts
});
```

With it, the checkbox above passes, an unnamed component that attaches internals fails like any unnamed control, and the switch is checked as a switch, so it fails without a name. `A11yCoreBuilder.installInternalsHook()` is the same function, as every binding's builder has it.

- **Content Security Policy.** It runs the script with the app window's `eval`, which works because Cypress strips the app's Content Security Policy by default. If yours keeps it (`experimentalCspAllowList`) and forbids `eval`, the hook can't run.
- **Frames inside the app don't get it**; `window:before:load` fires for the app's own window.
- **For test and audit runs.** The hook wraps `HTMLElement.prototype.attachInternals` (components get the same internals back), adds a stack frame to errors thrown through it, and keeps its record under a global symbol, where any script on the page can read every component's internals. That's why it's opt-in.
- **Without it**, the Command Log shows a `surea11y scan note` when the scan asked about such components, and `getScanNotes()` gives that note as `kind: 'internals-hook'`.

### Click handlers added from script: the listener hook

Most apps add their click handlers from script, where no page script can list them afterwards:

```html
<div class="save" role="button" tabindex="0">Save</div>
<script>
  document.querySelector('.save').addEventListener('click', save);
</script>
```

Enter and Space don't fire `click` on a `<div>`, so this button does nothing from the keyboard. Without help the scan can't see the listener, so `click-handler-keyboard-operable` doesn't report the element at all. `installListenerHook()` installs `@surea11y/core`'s opt-in listener hook (core 1.14.0 and later), which records the click, key, focus and mouse listeners the app adds, so the keyboard rules judge them. It has the internals hook's two forms: once in the support file, for every visit, or for one visit as `onBeforeLoad`:

```js
// cypress/support/e2e.js
import { installListenerHook } from '@surea11y/cypress';

installListenerHook();
```

```js
cy.visit('/settings', { onBeforeLoad: installListenerHook });
new A11yCoreBuilder().analyze().then((results) => {
  expect(results.engine.environment.listenerHook).to.equal('early');
});
```

To give one visit several hooks, call each in one `onBeforeLoad`: `onBeforeLoad: (win) => { installListenerHook(win); installLiveRegionHook(win); }`.

With it, the button above fails (`CLICK_HANDLER_NO_KEY_LISTENER`: no key listener anywhere a key event from it goes), and `mouse-only-event-handlers` and `widget-keyboard-focusable` count the listeners too. Only a hook installed before the app's scripts (`'early'`) proves a listener is missing; one installed later is `'late'`, and the rules then only ask. It wraps `addEventListener`, `removeEventListener` and the `on…` setters, with the app getting the same results and errors, and keeps its record under a global symbol: install it for test and audit runs. As with the internals hook, it runs with the app window's `eval`, and **only the app's own window gets it**: `window:before:load` and `onBeforeLoad` fire for that window, not for the frames inside it, so with `.frames(true)` a frame is judged without it. Without it, the Command Log shows a `surea11y scan note` when findings it would have decided were judged without it, and `getScanNotes()` gives that note as `kind: 'listener-hook'`. Core's [`INTEGRATION.md`](https://github.com/SureA11y/core/blob/main/docs/INTEGRATION.md#seeing-listeners-added-from-script-the-listener-hook) has the details, and its binding authors' guide the reason codes each hook decides. `A11yCoreBuilder.installListenerHook()` is the same function.

### Live regions: the live-region hook and announcements()

`installLiveRegionHook()` installs `@surea11y/core`'s opt-in live-region hook (core 1.14.0 and later), which records what the app's live regions are given while it runs, in the same two forms (the support file, or `onBeforeLoad`), for the app's own window only. The scan then asks about a region added with its text already in it, and one shown and filled at once, which screen readers commonly don't announce. And `A11yCoreBuilder.announcements()` returns what the app made available to announce, so a test can check that an action told the user something. It reads the app's window, as `cy.window()` gives it, and returns a chainable, like `.analyze()`:

```js
cy.visit('/settings', { onBeforeLoad: installLiveRegionHook });
cy.get('#save').click();
A11yCoreBuilder.announcements().then((said) => {
  // [{ text: 'Saved', politeness: 'polite', time: 1234.5, order: 7, behindModal: false, selector: '#status' }]
  expect(said.map((a) => a.text)).to.include('Saved');
});
```

Each entry names its region by `selector` (and `shadowHostSelectors` inside a shadow root; `null` for a region that has since left the page, such as a toast), which `cy.get(selector)` takes. It's `null` without the hook. A text given to a region behind an open modal dialog, which assistive technology did not get, is left out unless you pass `{ includeBehindModal: true }`, and comes marked `behindModal: true`. An option it doesn't know fails the test. This is what the app made available to announce, not what a screen reader said. The hook only observes, with one `MutationObserver`; see core's [`INTEGRATION.md`](https://github.com/SureA11y/core/blob/main/docs/INTEGRATION.md#seeing-what-live-regions-are-given-the-live-region-hook). `A11yCoreBuilder.installLiveRegionHook()` is the same function as the exported one.

### Forced colors

A page shown in forced colors (Windows high contrast) draws in the user's colors, not its own. `results.engine.environment.forcedColors` says which it was: `'active'` or `'none'`. To check a page under forced colors on purpose, emulate it through the DevTools protocol before visiting, in Chrome, Edge or Electron:

```js
// Cypress.automation() runs as soon as it's called, so put it in the command queue
cy.then(() => Cypress.automation('remote:debugger:protocol', {
  command: 'Emulation.setEmulatedMedia',
  params: { features: [{ name: 'forced-colors', value: 'active' }] }
}));
cy.visit('/');
new A11yCoreBuilder().analyze().then((results) => {
  expect(results.engine.environment.forcedColors).to.equal('active');
});
```

`remote:debugger:protocol` is only there in Chromium-family browsers, so not in Firefox. The contrast rules still measure the page's own colors under forced colors, since WCAG judges contrast in those, so results match a scan with forced colors off; a contrast finding the engine couldn't measure that way carries `details.forcedColors: true`. When forced colors were active, `formatFailures()` adds a line saying so, since it's easy to miss on a CI agent with high contrast turned on.

### Dark mode and phone width: scans under conditions

A page can fail differently in dark mode or at phone width: text that reads well on white fails contrast on a dark background, and a target big enough at 1280 pixels shrinks at 320. `.conditions()` scans the page as it is, then under each condition, and yields one result:

```js
new A11yCoreBuilder()
  .conditions([{ colorScheme: 'dark' }, { width: 320 }, { colorScheme: 'dark', width: 320 }])
  .analyze()
  .then((results) => {
    expect(getGatingFailures(results), formatFailures(results)).to.deep.equal([]);
  });
```

A condition sets a color scheme (`'light'` or `'dark'`), a viewport width in CSS pixels, or both. A width goes through `cy.viewport()`, keeping the height. A color scheme goes through the DevTools protocol (`Emulation.setEmulatedMedia`), so it needs a Chromium-family browser (Chrome, Edge, Electron); in Firefox or WebKit, `.analyze()` throws before any scan. The viewport and color scheme are put back after the last scan, and the scheme also when the test fails partway (Cypress resets the viewport between tests itself).

- A rule's outcome is its worst across the scans, so a contrast failure only in dark mode fails the rule.
- An occurrence is listed once per element, rule and reason code, with the `conditions` it appeared under (`['default', 'dark']`); `formatFailures()` prints them as `seen in: default, dark`.
- `results.conditionRuns` lists each scan's condition and `engine.environment`.
- The Command Log entries and `.reportOnly()` apply to the merged result.

Each condition is a full scan, so three conditions take about four times as long as one scan. `.frames(true)` can't be combined with `.conditions()` yet. A picture taken with `.screenshots()` under a condition has the condition in its file name.

### Registering a custom rule at runtime

```js
new A11yCoreBuilder()
  .withCustomRules({
    id: 'my-org-custom-rule',
    meta: { title: 'My custom rule', tags: ['custom'], defaultSeverity: 'serious' },
    // A real, live function -- no .toString() conversion needed here (see
    // "Why this needs no stringification" below).
    runInPage(ctx) {
      const el = ctx.document.querySelector('.my-widget');
      return el ? { outcome: 'fail', occurrences: [{ __node: el }] } : { outcome: 'notApplicable', occurrences: [] };
    }
  })
  .analyze();
```

A custom rule descriptor is the same shape as one of `@surea11y/core`'s own internal rule modules (`{ id, meta, runInPage, applicability?, data? }`) — see [`ENGINE_OPTIONS.md`](https://github.com/SureA11y/core/blob/main/docs/ENGINE_OPTIONS.md) for the full contract. Results appear in `checksResults` exactly like a built-in rule's. Registered per-scan only, and a custom rule whose `id` collides with a built-in one overrides it for that scan.

Pass an array to register several at once, or call `.withCustomRules()` again to add more — it accumulates rather than replacing:

```js
new A11yCoreBuilder()
  .withCustomRules([firstRule, secondRule])
  .withCustomRules(thirdRule) // adds a third, doesn't replace the first two
  .analyze();
```

**Why this needs no stringification, unlike driver-based bindings**: those bindings drive a *separate* JS realm (a browser process/page, different from the Node test process), so anything crossing their `page.evaluate()`-equivalent gets structurally cloned/JSON-serialized — a live function reference can't survive that, which is why their `withCustomRules()` calls `.toString()` on your function for you. Cypress test code runs **in the same browser tab** as the application-under-test, so there's no such network/IPC boundary. There *is* still a JS-realm boundary (the AUT lives in its own nested iframe), so `A11yCoreBuilder` reconstructs the engine's entry point inside that realm via `win.eval(...)` — but once crossed, a live cross-realm function call passes real object/function references; only `postMessage`/`structuredClone`-style APIs clone, and this isn't one. A function-source string is still accepted too, for parity with other bindings' accepted input.

Invalid input (a missing/empty `id`, or a `runInPage`/`applicability` that's neither a function nor a non-empty string) throws immediately from `.withCustomRules()` itself, rather than surfacing later as a silently-skipped rule.

### Checking against EN 301 549

EN 301 549, the standard the European Accessibility Act refers to, restates WCAG's Level A and AA criteria in its chapter 9. `.options({ profile })` runs the rules for its version, and each finding carries its EN 301 549 clause beside its WCAG criterion, in `meta.normativeMappings` (WCAG 1.1.1 is clause 9.1.1.1):

```js
// EN 301 549 V4.1.1 (WCAG 2.2 A and AA); 'en301549-v3.2.1' for V3.2.1 (WCAG 2.1 A and AA)
new A11yCoreBuilder()
  .options({ profile: 'en301549-v4.1.1' })
  .analyze()
  .then((results) => {
    results.engine.profile; // 'en301549-v4.1.1'
  });
```

`.withWcag()`, `.withRules()` and `.withTags()` select rules instead of a profile, so leave them out when scanning with one. As with any target, a scan with no failures means no rule found a violation, not that the page conforms: most criteria need a person to check them. A profile name core doesn't know is not an error: the scan runs without it, core warns in the page's console, and `results.engine.profile` is left out.

### Scanning with packs: standards, checklists and your own rules

A pack brings rules, variants of core's rules, a standard or a checklist, and their profiles and messages, from a package of its own: a national standard such as RGAA, or your organisation's accessibility policy. `@surea11y/core` runs a pack as it runs its own rules and standards, so its results, rollups and report entries look like core's. Packs need `@surea11y/core` 1.11.1 or later.

Install a published pack in your project, beside core and this package:

```bash
npm install @surea11y/core @surea11y/cypress cypress @acme/a11y-policy
```

Your project, this package and the pack then share one copy of core, so the core that checks the pack is the one that runs it. With two copies, a scan can skip the pack (see "When a pack doesn't run" below). In Cypress the plugin loads the pack in Node by the name `.withPacks()` is given, so that package has to be installed in the project.

A pack is prepared in Node, where `@surea11y/core/pack` reads core's rule modules, and a Cypress spec runs in the browser. So in Cypress `.withPacks()` takes each pack's module name, a package name or a path from the project root, and the binding's plugin prepares the pack in Node. Register the plugin in `setupNodeEvents`:

```js
// cypress.config.js
const { defineConfig } = require('cypress');
const surea11y = require('@surea11y/cypress/plugin');

module.exports = defineConfig({
  e2e: {
    setupNodeEvents(on, config) {
      return surea11y(on, config);
    }
  }
});
```

Return the config it returns: it tells the spec the plugin is there, for the [steps of each question](#findings-that-need-review-leans-and-how-to-check). `.analyze()` then asks the plugin, through `cy.task`, for the script that registers the packs, and runs it in the page, and in every same-origin frame with `.frames(true)`, before the scan. A pack's profile is chosen with `.options({ profile })`:

```js
new A11yCoreBuilder()
  .withPacks('@acme/a11y-policy') // a pack, by its package name
  .options({ profile: 'acme-web-2026' })
  .analyze()
  .then((results) => {
    results.engine.packs;   // ['@acme/a11y-policy@1.0.0']
    results.engine.profile; // 'acme-web-2026'

    // A checklist's items, each one result, beside core's WCAG rollups:
    results.rulesResults.filter((r) => r.meta && r.meta.standard === 'Acme web policy');
  });
```

**Several profiles at once.** `.options({ profile })` also takes a list, a pack's profile beside WCAG's or another pack's (`@surea11y/core` 1.15 and later). Each profile judges the page as it would alone, and the result reads as one profile with the rules of all, in the top frame and in each frame with `.frames(true)`:

```js
new A11yCoreBuilder()
  .withPacks('@surea11y/pack-wai-aria')
  .options({ profile: ['wcag22-aa', 'wai-aria-1.2'] })
  .analyze()
  .then((results) => {
    results.engine.profiles; // ['wcag22-aa', 'wai-aria-1.2']
    // A rule both run is one check: its outcome is the worst, and its
    // verdicts say what each profile makes of it.
    results.checksResults.find((c) => c.ruleId === 'aria-allowed-attr').verdicts;
  });
```

A profile that didn't run is in `results.engine.profilesNotRun`, with why, and `getScanGaps()` reports it as `'profile-not-run'`. Core's [`OUTPUT_SCHEMA.md`](https://github.com/SureA11y/core/blob/main/docs/OUTPUT_SCHEMA.md#several-profiles) has the whole result.

A pack's own rules appear in `checksResults` like core's, with ids that start with its namespace (`acme-no-autoplay`). Without its profile, a pack's rules run only when selected, with `.withRules()` or by a tag. `@surea11y/core`'s HTML, SARIF and JUnit reports show a standard's or a checklist's items in a section of their own. Pass an array, or call `.withPacks()` again, to scan with several packs.

The plugin loads a pack with Node's `require`, from the project root, and keeps it for the rest of the run, so a change to a pack's file shows on the next `cypress run`, or after restarting `cypress open`. A pack object, as the other bindings take, throws at `.withPacks()`: it can't be prepared in the browser. Without the plugin, the test fails with Cypress's own message that the task `surea11y:packScript` was not handled. A pack rule that writes `meta.review` gives its questions their steps, from the same plugin.

**Writing a pack.** A pack is an object made with `definePack` from `@surea11y/core/pack`. [`examples/acme-policy-pack.js`](./examples/acme-policy-pack.js) is a small one: a house rule, a checklist profile (WCAG 2.2 A and AA, `region`, and the house rule) and two checklist items. `npm run example:pack` scans a page with it, naming it by its path (`'./examples/acme-policy-pack.js'`), and [`examples/e2e-test-example.cy.js`](./examples/e2e-test-example.cy.js) uses it as a test gate. For a pack of your own, `npx surea11y-pack new <folder>` (from `@surea11y/core`) writes a package that works as generated, with its tests, docs and lint; core's [`PACKS.md`](https://github.com/SureA11y/core/blob/main/docs/PACKS.md) is the guide.

**When a pack doesn't run.** The plugin builds the page's script with the `@surea11y/core` this binding loads, and checks each pack as it does: for a pack that core can't run, such as one whose `core` range leaves out the installed core, or whose profile names a rule that doesn't exist, the test fails before scanning, with core's message naming the pack. A pack the page then doesn't run (one named with a raw `.options({ packs })` and never registered, or a page running another core version, when two copies of core are installed) is listed in `results.skippedPacks` with the reason. `getScanGaps()` reports that as `'pack-skipped'`, and the Command Log shows a `surea11y scan gap` entry, so a test gate that asserts on `getScanGaps(results)` fails rather than passing with the pack's checks never run.

### Style sheets from another origin

A page's script can't read the rules of a style sheet served from another origin (a CDN, a fonts service), so a check that reads the CSS, such as `css-orientation-lock`, can't tell whether it holds an orientation lock and asks about it. With `@surea11y/core` 1.14.0 or later, `analyze()` first fetches, in the page, every such sheet whose server shares it (CORS), and gives core its text, which it then checks. A spec runs in the browser, so a sheet whose server doesn't share it stays unread, and the check asks as before (the other bindings fetch those from Node). It's on by default; each request is given up after five seconds. To send no request but the page's own:

```js
new A11yCoreBuilder().fetchStyleSheets(false).analyze();
```

### Element addressing beyond a CSS selector

Every occurrence already carries `selector` and (with `.elementRef(true)`, above) a live `Element`. It also carries `structuralPath` — a sibling-index path from the document root down to the flagged element (e.g. `[1, 0, 2]`) — a more robust identity than a selector string alone, since it survives some DOM changes a selector wouldn't. No opt-in needed.

An occurrence inside a shadow tree also carries `shadowHostSelectors`: the selectors of the shadow hosts leading to it, outermost first, each resolved in the tree that holds it. Its `selector` then holds only inside the last host's shadow root, so `document.querySelector(selector)` finds another element or none, and its `structuralPath` is `null`. `.elementRef(true)`, the Command Log and `formatFailures()` all follow the hosts (`@surea11y/core` 1.10.0 and later). See [`OUTPUT_SCHEMA.md`](https://github.com/SureA11y/core/blob/main/docs/OUTPUT_SCHEMA.md) for the full field description.

## What changes with `@surea11y/core` 1.21

With `@surea11y/core` 1.21.0, what a scan through this binding shows differently from 1.20 (core's [`CHANGELOG.md`](https://github.com/SureA11y/core/blob/main/CHANGELOG.md) has the full list):

- **Best practices are optional.** A scan that selects no rules no longer runs the rules that map to no WCAG criterion, such as `region`, `heading-order` and `empty-heading`. To run them, call `.withBestPractices()`: on its own it runs only those, and beside `.withWcag()` it adds them to the target.
- **18 best-practice rules now fail** what they used to ask about, such as a skipped heading level or a page with no main landmark. If you run the best practices and gate on failures, expect new ones.
- **A new question.** `link-line-contrast` (1.4.11) asks about a link that only a faint underline or border sets apart from the text around it.
- **Text on a simple gradient is measured**, so some contrast questions become passes or failures.

## What changes with `@surea11y/core` 1.16 to 1.18

With `@surea11y/core` 1.18.0, what a scan through this binding shows differently from 1.15 (core's [`CHANGELOG.md`](https://github.com/SureA11y/core/blob/main/CHANGELOG.md) has the full list):

- **New rules.** In a browser, `focus-not-obscured-minimum` (2.4.11) and `focus-not-obscured-enhanced` (2.4.12) ask about fixed or sticky boxes that focus can hide behind, and `reflow-horizontal-scroll` (1.4.10) and `resize-text-content-loss` (1.4.4) measure the layout and ask, never fail. `target-size-enhanced` (2.5.5) fails targets under 44 by 44 CSS pixels; `form-group-name-present` (1.3.1), `symbol-graphic-contrast` (1.4.11), `link-name-quality-link-only` (2.4.9) and `page-zones-landmark` (a best practice) ask. A full scan takes a little longer in Chromium for them (about 4% in 1.17 and 9% in 1.18, by core's measures).
- **A time budget and a cap.** `.options({ timeBudgetMs })` stops starting rules once the scan has spent that long, the style sheets the binding fetches included, and a scan cut short is a `'scan-incomplete'` gap, never a clean scan. `.options({ output: { maxOccurrencesPerRule } })` keeps at most that many occurrences per rule, failures first, without changing outcomes or gates.
- **Results you may notice.** A few findings that failed now ask: a video with a poster and no name, and a list item whose list's role replaces list. `target-size-minimum` measures every interactive widget, not only buttons and links, and gives unstyled native controls their exception; `aria-disabled` exempts contrast only on controls. Messages name the root cause (why an element has no name, a likely typo in a role or attribute) and describe the check instead of naming the criterion, so a test that matches a message's text may need the new wording; outcomes and reason codes are unchanged.
- **Profiles for WCAG 2.0 and 2.1**, beside 2.2's: `.options({ profile: 'wcag21-aa' })` and the others judge the page by that version and level; `section508` is deprecated for `wcag20-aa`, which gives the same results.
- **Packs.** A pack whose `core` range leaves out 1.18 (such as `~1.17.0`) is skipped, a `'pack-skipped'` gap; widen its range to `^1.18.0`.
- **Stricter options.** More option values are checked, with a warning, and refused under `strictOptions: true`.

## What changes with `@surea11y/core` 1.15

With `@surea11y/core` 1.15.0, what a scan through this binding shows differently (core's [`CHANGELOG.md`](https://github.com/SureA11y/core/blob/main/CHANGELOG.md) has the full list):

- **WCAG fails only where WCAG fails.** Where only WAI-ARIA or the HTML content model is broken (an attribute the role doesn't support, an unnamed grid or dialog, a heading in a list), the ARIA and HTML structure rules now ask (`cantTell`, uncertainty `spec-only`) instead of failing. The findings keep their reason codes, so baselines still match, and a gate on `fail` no longer fails on them.
- **The app under test is still judged as the page.** Core 1.15 reads a document shown in a frame as no page of its own, and Cypress shows the app in one, so `analyze()` passes `topLevelDocument: true` for it. Frames inside the app are read as the browser reads them: one under `aria-hidden` or `inert` as such, one behind an open modal dialog left out, one in a shadow root through its host ([more](#scanning-every-frame-including-same-origin-iframes)).
- **Several profiles at once.** `.options({ profile: ['wcag22-aa', 'wai-aria-1.2'] })`, with the packs that bring them, judges the page by each; a profile that can't run is a `profile-not-run` gap ([more](#scanning-with-packs-standards-checklists-and-your-own-rules)).
- **A picture in the state the finding was made in.** A `text-spacing-content-loss` finding is also pictured with the spacing applied ([more](#a-picture-of-each-failing-element)).
- **How to check by hand.** Core's procedures say how a person assesses each criterion, and its HTML report lists what a scan leaves to a person.
- **Roles follow WAI-ARIA more closely:** `role="text"` names no role, and an image with a presentational role and a global ARIA attribute keeps its role, so it fails without `alt`.

## What changes with `@surea11y/core` 1.14

With `@surea11y/core` 1.14.0, what a scan through this binding shows differently (core's [`CHANGELOG.md`](https://github.com/SureA11y/core/blob/main/CHANGELOG.md) has the full list):

- **Status messages.** `live-region-announcements` (4.1.3) asks about a live region hidden with `aria-hidden` or `inert`, or left `aria-busy`. With [`installLiveRegionHook()`](#live-regions-the-live-region-hook-and-announcements) it also asks about one added with its text or shown and filled at once, and `A11yCoreBuilder.announcements()` reads what the page made available to announce.
- **Listeners added from script.** With [`installListenerHook()`](#click-handlers-added-from-script-the-listener-hook), `click-handler-keyboard-operable` judges a click listener added with `addEventListener` as an inline `onclick`, and fails a focusable control that no key listener can reach (`CLICK_HANDLER_NO_KEY_LISTENER`); `mouse-only-event-handlers` asks about pointer listeners added from script. Both rules' messages now say "click handler" rather than "onclick handler".
- **Roles that depend on context.** `aria-allowed-attr` no longer fails `aria-expanded` on a text input whose `list` names a `<datalist>` (a combobox), and now judges `<td>`: `cell` in a table, `gridcell` in a grid. `label-in-name` checks a `<td>` in a grid. `heading-order` and `page-has-heading-one` count a heading marked `role="none"` that can take focus or has a global ARIA attribute, as browsers do.
- **Style sheets from another origin are checked.** `analyze()` fetches, in the page, the style sheets it can't read whose server shares them, and core checks them, so `css-orientation-lock` finds a lock in a CDN's CSS instead of asking (`.fetchStyleSheets(false)` turns it off). [More](#style-sheets-from-another-origin).
- **No WCAG criterion passes yet, and fewer are `notApplicable`.** A criterion passes only when its rules check everything it asks, and none is listed as checked in full yet, so where its rules all pass it is `cantTell` (`composite.rollup.cantTell.partialCheck`). A criterion whose rules all found nothing is `notApplicable` only for 2.4.3, 2.4.4, 2.4.7, 2.4.9, 2.5.3 and 4.1.1, whose rules find every case, and `cantTell` otherwise (`composite.rollup.cantTell.partialCoverage`). `page-title-patterns` asks about every page title, so 2.4.2 is `cantTell` on a page with one. A gate that asserted a criterion `pass` or `notApplicable` now sees `cantTell`; gate on rule failures (`getGatingFailures()`) instead.
- **New checks.** `click-handler-keyboard-operable` (2.1.1, 2.1.3) fails a button-like role with a click handler nothing can focus, and asks about one with no key handler; `focus-not-removed-by-script` (2.1.1, 2.4.7) fails an element whose `onfocus` only blurs it; `aria-owns-valid` (1.3.1, 4.1.2) fails an element owned twice. These ask: `widget-keyboard-focusable` (2.1.1), `invalid-field-error-message` (3.3.1), `live-region-announcements` (4.1.3), `aria-expanded-state-mismatch` (4.1.2), `moving-content-pausable` (2.2.2), `image-of-text` (1.4.5), and the best practices `label-for-valid` and `control-name-title-only`.
- **Placeholders below the contrast ratio fail** when the page chose their colours; in the browser's own colours they are not reported. They used to be questions.
- **More questions in some places**, fewer in others: `css-hidden-focus` asks about a link in a closed off-canvas menu or a container clipped to nothing; contrast is measured over solid backgrounds, empty background layers, `::before` strips and drop shadows it used to ask about; `link-name-quality` knows more French generic phrases.
- **Questions lean, and say how to answer them.** A `cantTell` occurrence can carry a `lean` (which way the evidence points, and why) and carries `howToCheck` (the steps to answer it), which `analyze()` adds through the plugin when `setupNodeEvents` returns its config. `formatFailures()` lists findings in the order a review takes and shows both. [More](#findings-that-need-review-leans-and-how-to-check).
- **Two more opt-in hooks.** `installListenerHook()` lets the keyboard rules see click handlers added from script, and `installLiveRegionHook()` records what live regions are given, which `A11yCoreBuilder.announcements()` returns. [More](#click-handlers-added-from-script-the-listener-hook).
- **Some reason codes are split by cause** (`LIST_ITEM_ROLE_OVERRIDDEN`, `LIST_ROLE_OVERRIDDEN`, `DUPLICATE_ID_IN_SHADOW_TREE`, `DEFAULT_LANG_INVALID`, `IMAGE_ONLY_CONTROL_CONTENT`, `HEADING_LIKE_NUMBER`, `HEADING_LIKE_LINK`). Core's baselines still match a 1.13 entry to its finding under the new code, and `migrateBaselineEntries()` rewrites a baseline; see core's [`BASELINE.md`](https://github.com/SureA11y/core/blob/main/docs/BASELINE.md#upgrading).

## What changes with `@surea11y/core` 1.12

This release needs `@surea11y/core` 1.12.0. What a scan through this binding shows differently (core's [`CHANGELOG.md`](https://github.com/SureA11y/core/blob/main/CHANGELOG.md) has the full list):

- **An empty heading now fails an unscoped scan.** `empty-heading` used to ask about a heading with no accessible name; it now fails it. It's a best practice, so it runs in a scan that selects nothing and with `.withBestPractices()`, not under `.withWcag()`, tags or a profile. A gate on a page with `<h2></h2>` that asserted no failures now fails: fix the heading, or scan a WCAG target.
- **Scans that pick rules report their criteria.** `.withRules('img-alt-present')`, a non-WCAG tag or `.withBestPractices()` now fill `rulesResults` with the WCAG criteria those rules belong to, where it was empty. A criterion whose other rules weren't selected is `cantTell` (`reasonCode` `composite.rollup.cantTell.notSelectedChild`), and each check's `rollupIds` names the criteria it was added for. `.wcagLevel()` keeps those criteria to a level.
- **Four rules count towards more criteria**, as W3C's ACT rules map them: `input-image-alt-present` adds 4.1.2, `aria-roles-valid` 1.3.1, `link-name-present` 2.4.9 (AAA), and `meta-refresh-timing-absent` 2.2.4 and 3.2.5 (AAA). The findings don't change; the 1.3.1 and 4.1.2 rollups can now fail where they passed.
- **Unnamed custom elements are questions.** A defined custom element with no visible name may name itself through `ElementInternals`, so it's `cantTell` (`name_internals`) where it used to fail. [`installInternalsHook()`](#web-components-the-internals-hook) lets the engine decide.
- **`engine.wcagLevel`** records the level a scan was gated by, and [`.wcagLevel()`](#usage) sets it.
- **`engine.environment.forcedColors`** records whether the page was in [forced colors](#forced-colors).
- **A custom rule you exclude** isn't a scan gap any more, so `.disableRules()` of one logs no `surea11y scan gap`.
- **Rule IDs in another case select their rule**: `.withRules('IMG-ALT-PRESENT')` used to throw `INVALID_RUN_ONLY` or be ignored.
- **`runOnly.optInTags` on its own throws** `INVALID_RUN_ONLY`; it was accepted and did nothing. Opt-in rules are unlocked with `.options({ optInRules })`.
- **A finding in a shadow tree is located through its hosts**, as `#card >>> img`, in core's HTML report, SARIF, JUnit and baselines, as `formatFailures()` already did.
- **An inline `policyContract`** with an unknown value in `allowedOutcomes` or `allowedConfidence` drops that value with a warning, where it turned every check into `cantTell`.

## What changes with `@surea11y/core` 1.11

The binding passes rule IDs, tags and options through to the engine, so these show in results without a change here (see core's [`CHANGELOG.md`](https://github.com/SureA11y/core/blob/main/CHANGELOG.md) for the full list):

- **Messages are reworded** in all five languages to say plainly what is wrong and what to do (`This <img> has no alt attribute.`). Message keys, rule IDs, reason codes and baselines are unchanged; a test that matches message text needs the new wording.
- **Contrast and target size measure what is on screen.** In a browser, the contrast rules check only text a reader can see, measure it against what is painted under it, and measure form field values and placeholders. `target-size-minimum` measures the area a pointer can hit, and exempts only links in a sentence. Expect new findings, and some old ones gone.
- **`aria-hidden-focus` maps to 4.1.2 only**, no longer to 2.4.7 Focus Visible, so `.withTags('wcag2aa')` alone no longer selects it.
- **A custom rule counts toward its WCAG criterion.** A `.withCustomRules()` rule with `meta.wcagSc` (or a WCAG `normativeMappings` entry) fails that criterion's rollup when it fails, and custom rules run after core's.
- **On/off options read as meant**: `.options({ perfStats: 'false' })` is off, where it was on. `.options({ strictOptions: true })` rejects any option the engine doesn't read (see [Errors for input the engine can't use](#errors-for-input-the-engine-cant-use)).

## TypeScript

`src/A11yCoreBuilder.d.ts` (re-exported from `src/index.d.ts`, wired up via `package.json`'s `types` field) ships types for the whole builder API, `formatFailures()`, `getScanGaps()` and `formatOccurrenceLocation()`. The result shapes (`A11yCoreResult`, `CheckResult`, `Occurrence`, `CompositeResult`, etc.) are built on the types `@surea11y/core` ships, which follow [`OUTPUT_SCHEMA.md`](https://github.com/SureA11y/core/blob/main/docs/OUTPUT_SCHEMA.md), adding only `occurrence.element` (for `.elementRef(true)`), `occurrence.screenshot` and `occurrence.stateScreenshots` (for `.screenshots()`, `CypressScreenshot` and `CypressStateScreenshot`, with its options as `CypressScreenshotOptions`) and the `.frames(true)` shapes. `EngineErrorCode`, `ScanGap`, `ScanNote` and the other names are exported too, and so are `withWcag()` and `wcagLevel()` (`WcagVersion`, `WcagLevelInput`), `plannedChecks()`/`plannedCriteria()` (chainables of `PlannedCheck[]` and `PlannedCriterion[]`), `getScanNotes()` (with its `hookReasonCodes` option, `HookReasonCodes`), `formatFailures()`'s review groups (`ReviewGroup`) and its `howToCheck`, `hookReasonCodes` and `failOnSeverity` options, `installInternalsHook()`, `installListenerHook()` and `installLiveRegionHook()` (each also a static method of the builder), `A11yCoreBuilder.announcements()` (a chainable of `LocatedAnnouncement[] | null`), `getGatingFailures()` and `SEVERITIES`, `.conditions()` (`ScanCondition`, with `occurrence.conditions` and `conditionRuns` on the merged result), and `withPacks()`, which takes module names; `@surea11y/cypress/plugin` has its own types, and is typed to return the config it is given. An occurrence's `lean` and `howToCheck` come with core's types. Code that handles every `ScanGap` kind it knows and treats the rest in an `else` branch needs a branch for `'pack-skipped'`, which carries `pack` rather than `selectors`, for `'profile-not-run'` (`@surea11y/binding-base` 1.7.0 and later), which carries `profile`, and for `'scan-incomplete'` (`@surea11y/binding-base` 1.8.0 and later), which carries `incomplete`; or it reads `selectors` only where `'selectors' in gap`. `tests/types.test.js` compiles a typical spec against them. `analyze()` is typed `Cypress.Chainable<A11yCoreResult | A11yCoreMultiFrameResult>` — narrow on `'topFrame' in results` (or cast, if you already know which mode you called) to get the specific shape back.

## Relationship to the sibling bindings

This binding's builder API is deliberately close to `@surea11y/playwright`'s, `@surea11y/puppeteer`'s, `@surea11y/selenium`'s, and `@surea11y/webdriverio`'s — same method names, same mutability contract, same result shapes wherever Cypress's own architecture allows it. `A11yCoreBuilder` here extends `A11yCoreBuilderBase` from [`@surea11y/binding-base`](https://github.com/SureA11y/binding-base), a small shared package all of these bindings depend on for their common, non-driver-specific logic (`include`/`exclude`/`withTags`/`disableTags`/`withRules`/`disableRules`/`withWcag`/`withBestPractices`/`includeMode`/`wcagLevel`/`options`/`reportOnly`/`elementRef`/`frames`, `withCustomRules()`'s validation, `formatFailures()`, `getScanGaps()`, and finding an occurrence through its shadow hosts). The real differences, all driven by Cypress's fundamentally different architecture (test code runs in-browser, not as a separate automation-process driver), stay local to this project's own `A11yCoreBuilder.js`:

- No `{ page }`/`{ browser }`/`{ driver }` constructor argument (see above).
- `analyze()` returns a Cypress chainable, not a `Promise`.
- `withCustomRules()` needs no function-to-string conversion.
- `withPacks()` takes module names, which the plugin prepares in Node, rather than pack objects.
- The steps for questions (`howToCheck`) are added in Node by the plugin, through `cy.task`; the other bindings add them in their own process. The hooks are installed through `window:before:load` or `onBeforeLoad`, in the app's window only, and `announcements()` returns a chainable.
- An engine error reaches the test as thrown, with its `code`; the driver-based bindings rebuild it on the Node side.
- `.elementRef(true)` attaches a plain `Element`, not a driver-native handle.
- `.frames(true)` cannot reach genuinely cross-origin iframes — an honest, real limitation the driver-based bindings don't have.
- `analyze()` writes `Cypress.log()` Command Log entries automatically — the driver-based bindings run as plain Node test processes (Jest/Mocha/etc.) with no equivalent live-reporter object to write to; their readable-output story is `formatFailures()` instead (same package, shared across bindings — see "Readable console/CI output on failure" above), which is what this binding also falls back to for a plain-text/CI failure message.

Also see `@surea11y/core`'s [`BINDING_AUTHORS_GUIDE.md`](https://github.com/SureA11y/core/blob/main/docs/BINDING_AUTHORS_GUIDE.md) — a reference for building a binding like this one.

## Maintainer

Maintained by [Jorge Rumoroso](https://github.com/rumoroso).

## License

MIT — see [`LICENSE`](./LICENSE).

This package depends on [`@surea11y/core`](https://github.com/SureA11y/core), which is MPL-2.0. MPL-2.0's copyleft is file-level and applies only to `@surea11y/core`'s own source files; consuming it as a normal package dependency doesn't affect this package's license.
</content>
</invoke>
