'use strict';

const core = require('@surea11y/core');
// The browser-safe part of core's steps for questions: which findings each
// hook decides (for the scan notes) and an occurrence's own outcome. The
// steps themselves are read in Node, by the plugin.
const { HOOK_REASON_CODES, occurrenceOutcome } = require('@surea11y/core/how-to-check');

const { runa11yCoreInPage, preloadStyleSheets, getAnnouncements } = core;
// Core 1.15.0 and later: puts the page in the state a finding was made in
// (the WCAG text spacing), for its picture in that state. undefined before.
const { evidenceState } = core;
// The tasks @surea11y/cypress/plugin (src/plugin.js) registers: one prepares
// packs in Node, one lists what a scan will check, one adds the steps that
// answer each question. Named here, not imported: this file runs in the
// browser. PLUGIN_KEY is what the plugin sets in the config it returns, so
// the spec knows the steps' task is there.
const TASK = 'surea11y:packScript';
const PLANNED_TASK = 'surea11y:planned';
const HOW_TO_CHECK_TASK = 'surea11y:howToCheck';
const FAIL_GATE_TASK = 'surea11y:failGate';
const PLUGIN_KEY = 'surea11yPlugin';
const {
  A11yCoreBuilderBase,
  getScanGaps,
  getScanNotes,
  queryOccurrenceElement,
  toReconstructableSource,
  planScreenshots,
  screenshotFrameKey,
  screenshotToken,
  prepareElementScreenshot,
  releaseElementScreenshot,
  // binding-base 1.7.0 and later: a finding's picture in the state it was
  // made in. undefined before, and then no such picture is taken.
  prepareStateScreenshot,
  releaseStateScreenshot,
  evidenceStateOf,
  stateScreenshotFileName,
  conditionLabel,
  mergeConditionResults,
  // How .frames(true) finds and reads each frame (binding-base 1.7 and
  // later); undefined before, and then every same-origin <iframe> is scanned.
  findFrameElements,
  readFrameElement,
  isFrameDocumentEmpty,
  frameReadingOptions,
  frameEngineOptions,
  inheritFrameReading: inheritFrameReadingOf
} = require('@surea11y/binding-base');

// What a frame is under, with what the frames around it are under
// (binding-base 1.7 and later; aria-hidden and inert alike).
const inheritFrameReading = inheritFrameReadingOf || ((above, reading) => ({
  ariaHidden: !!((above && above.ariaHidden) || (reading && reading.ariaHidden)),
  inert: !!((above && above.inert) || (reading && reading.inert))
}));

// Where .screenshots() pictures go without `dir`, under Cypress's own
// screenshots folder.
const SCREENSHOTS_FOLDER = 'surea11y';

// The notes of getScanNotes() the Command Log shows, each once per builder:
// how the page was loaded, which a scan can't fix afterwards.
const HOOK_NOTES = ['internals-hook', 'listener-hook', 'live-region-hook'];

// engineOptions.timeBudgetMs as core 1.18.0 reads it: a finite number above
// 0, or null for none (left out, Infinity, or a value core refuses).
function readTimeBudget(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}
// The least budget left to a scan after fetching style sheets: core reads 0
// as no budget, so a budget spent is passed as one that ends at once.
const MIN_BUDGET_MS = 0.001;

// The engine compiled once per document and kept, as the other bindings keep
// it in the page: its source is megabytes, and each call starts from nothing.
// Keyed by document: cy.visit() keeps the window object, not the realm the
// engine was compiled in.
const enginesByDocument = new WeakMap();
let engineSource = null;
function engineIn(win) {
  const doc = win.document;
  let engine = enginesByDocument.get(doc);
  if (!engine) {
    if (engineSource === null) engineSource = '(' + runa11yCoreInPage.toString() + ')';
    engine = win.eval(engineSource);
    enginesByDocument.set(doc, engine);
  }
  return engine;
}

// binding-base's in-page screenshots step, run in a window of the app: the
// spec reaches it directly, so it runs there from its source, as the scan
// does (see _runInWindow()), with no serialization in between.
function evaluateInFrame(win, fn, args) {
  return win.eval('(' + fn.toString() + ')')(...args);
}

// The hooks registered for every visit, by installer.
const registeredHooks = new Set();

// One of core's hook scripts (1.14.0 and later for the listener and
// live-region hooks), in the app's window: in `win`, or, with no argument,
// in the app's window on every visit from then on, through
// `window:before:load`. Registering again does nothing.
function installHook(method, scriptName, win) {
  if (typeof core[scriptName] !== 'function') {
    throw new Error(`${method}(): needs @surea11y/core 1.14.0 or later, which has ${scriptName}().`);
  }
  if (win !== undefined) {
    if (!win || typeof win.eval !== 'function') {
      throw new TypeError(`${method}(): expected the app's window (as onBeforeLoad gives it), or no argument to install it on every visit.`);
    }
    win.eval(core[scriptName]());
    return;
  }
  if (typeof Cypress === 'undefined' || typeof Cypress.on !== 'function') {
    throw new Error(`${method}(): call it from a Cypress support file or spec.`);
  }
  if (registeredHooks.has(method)) return;
  registeredHooks.add(method);
  Cypress.on('window:before:load', (appWindow) => appWindow.eval(core[scriptName]()));
}

/**
 * Installs @surea11y/core's opt-in internals hook, so a scan can read the
 * names, states and roles web components set through a private
 * ElementInternals.
 *
 * - With no argument, in the support file (or a spec, before cy.visit()):
 *   registers a `window:before:load` handler that installs it in the app's
 *   window before the app's scripts, on every visit from then on.
 *   Registering again does nothing.
 * - With a window: installs it there, for one visit:
 *   `cy.visit(url, { onBeforeLoad: installInternalsHook })`.
 *
 * It runs the script with the window's eval, which needs Cypress's default
 * Content Security Policy stripping. Frames inside the app don't get it.
 * @param {Window} [win]
 */
function installInternalsHook(win) {
  return installHook('installInternalsHook', 'internalsHookScript', win);
}

/**
 * Installs @surea11y/core's opt-in listener hook, so the keyboard rules see
 * the event listeners the app adds from script (`addEventListener`,
 * `el.onclick = fn`), which no page script can list. Without it a
 * `<div role="button">` given a click listener from script goes unjudged.
 * The same two forms as installInternalsHook(): no argument in the support
 * file for every visit, or `cy.visit(url, { onBeforeLoad:
 * installListenerHook })` for one. Needs @surea11y/core 1.14.0 or later.
 * @param {Window} [win]
 */
function installListenerHook(win) {
  return installHook('installListenerHook', 'listenerHookScript', win);
}

/**
 * Installs @surea11y/core's opt-in live-region hook, which records what the
 * app's live regions are given while it runs: the scan then asks about a
 * region added with its text already in it, and
 * A11yCoreBuilder.announcements() returns what the app made available to
 * announce. The same two forms as installInternalsHook(). Needs
 * @surea11y/core 1.14.0 or later.
 * @param {Window} [win]
 */
function installLiveRegionHook(win) {
  return installHook('installLiveRegionHook', 'liveRegionHookScript', win);
}

// Whether @surea11y/cypress/plugin's config reached the spec: the plugin
// sets PLUGIN_KEY in the config setupNodeEvents returns, in `expose` where
// Cypress has it and in `env` before. A spec can't ask whether a task is
// registered, and a task that isn't fails the test.
function pluginRegistered() {
  try {
    if (typeof Cypress.expose === 'function') return !!Cypress.expose(PLUGIN_KEY);
    return !!Cypress.env(PLUGIN_KEY);
  } catch {
    return false;
  }
}

// A copy of `value` a task can take as its argument: JSON, without the
// elements .elementRef(true) put on the occurrences.
function forTask(value) {
  return JSON.parse(JSON.stringify(value, (key, v) => (v && typeof v === 'object' && typeof v.nodeType === 'number' ? undefined : v)));
}

/**
 * Cypress binding for surea11y -- scans a real, already-rendered page.
 *
 * new A11yCoreBuilder()
 *   .include('#main')
 *   .exclude('.cookie-banner')
 *   .withTags(['wcag2a', 'wcag2aa'])
 *   .disableRules(['meta-refresh-no-exceptions'])
 *   .options({ contrast: { mode: 'auditorAssist' } })
 *   .analyze()
 *   .then((results) => {
 *     expect(results.checksResults.filter((r) => r.outcome === 'fail')).to.have.length(0);
 *   });
 *
 * `results` is @surea11y/core's own native result shape (checksResults /
 * rulesResults -- see ../core/docs/OUTPUT_SCHEMA.md), not the
 * violations/passes/incomplete/inapplicable shape used by other tools in
 * this space. Method names are modeled on common conventions in this space
 * (and this package's own sibling bindings) for migration ease, but the
 * richer native schema is kept as-is.
 *
 * Extends `A11yCoreBuilderBase` (from `@surea11y/binding-base`), which owns
 * every method with no driver-specific work at all -- `include()`/
 * `exclude()`/`withTags()`/`disableTags()`/`withRules()`/`disableRules()`/
 * `options()`/`reportOnly()`/`elementRef()`/`frames()`/`withCustomRules()`'s
 * validation, and `_buildEngineArgs()`. This class adds exactly the parts
 * that are genuinely Cypress-specific: `analyze()`'s injection mechanics,
 * frame traversal, `_attachElementRefs()`, and (see below) opting out of the
 * base's default customRules stringification. See
 * `../binding-base/README.md` for what's shared and why.
 *
 * No `{ page }`/`{ browser }`/`{ driver }` constructor argument, unlike every
 * sibling binding (Playwright/Puppeteer/Selenium/WebdriverIO) -- there's no
 * such handle in Cypress. `cy` is ambient in every spec file and *is* the
 * driver; this class calls `cy.window()` itself inside `analyze()`.
 *
 * ## `analyze()` returns a Cypress chainable, not a Promise
 *
 * `cy.*` commands are queued, not `await`able -- mixing `async`/`await` with
 * them breaks Cypress's retry/ordering guarantees.
 * So, unlike every sibling binding's `async analyze()`, this one ends its
 * internal chain with `cy.window().then(...)` and returns that chainable
 * directly. Use `.then()` to get the result, the way every other `cy.*`
 * command works -- never `await new A11yCoreBuilder().analyze()`.
 *
 * ## The realm boundary
 *
 * Cypress test code and the application-under-test (AUT) run in the same
 * browser tab, so there's no network/IPC serialization boundary the way
 * there is for Playwright/Puppeteer/Selenium/WebdriverIO's `page.evaluate()`
 * equivalent -- but the AUT still lives in its own nested iframe, a distinct
 * JS *realm* from the spec file's own top-level code. `runa11yCoreInPage`
 * references ambient `document`/`window` in its body; naively calling it
 * with `.call(win, ...)` only rebinds `this`, it does NOT relocate which
 * realm's globals the function's own body closes over -- it would silently
 * keep scanning the Cypress runner's own chrome, not the AUT. This class
 * instead reconstructs the function's *source* inside the target window's
 * own realm via `win.eval(...)`, so its internal `document`/`window`
 * references resolve correctly. Verified against a real Cypress run, not
 * just reasoned about.
 *
 * Because of that same realm access, a live `customRules` function (defined
 * back in the spec's own realm) can be passed straight through with no
 * `.toString()` conversion -- unlike every sibling binding's
 * `withCustomRules()`. See `_normalizeCustomRule()` below.
 *
 * ## Scanning every frame, including same-origin nested iframes
 *
 * `.frames(true)` recurses into every same-origin `<iframe>` reachable from
 * the top window (and their own nested iframes), the same
 * `{ topFrame, frames }` shape the sibling bindings return. **Genuinely
 * cross-origin iframes are a real, honest limitation here** -- unlike the
 * other four bindings (which reach every frame via CDP/WebDriver at the
 * automation-process level, outside the browser's same-origin policy),
 * Cypress spec code runs as ordinary in-page JavaScript and is fully subject
 * to it. Reading a cross-origin iframe's `contentWindow.document` throws a
 * real `SecurityError`, verified empirically against `https://example.org/`
 * embedded in an unrelated-origin fixture (see tests/builder.cy.js) --
 * there is no escape hatch for this today (`cy.origin()`
 * switches Cypress's *entire* primary browsing context to a different origin
 * for a whole callback block; it doesn't grant access into an already-loaded
 * cross-origin iframe nested inside the *current* origin's page). A
 * cross-origin sub-frame is reported as `{ url, error }` in the `frames`
 * array, the same shape a detached/sandboxed frame gets in the sibling
 * bindings, rather than aborting the whole scan.
 *
 * By default `analyze()` returns every rule's outcome, including
 * `pass`/`notApplicable` -- surea11y's own deliberate "not a
 * violations-only list" design (see surea11y's docs/OUTPUT_SCHEMA.md).
 * Opt in to a lighter payload with `.reportOnly(['fail', 'cantTell'])`.
 *
 * Opt in to a live DOM `Element` per occurrence (instead of just a CSS
 * selector string) with `.elementRef(true)`, so you can act on the flagged
 * element directly -- e.g. `cy.wrap(occurrence.element).click()` -- rather
 * than re-resolving its selector yourself. Unlike the sibling bindings
 * (which hand back a driver-native `ElementHandle`/`WebElement`), Cypress
 * has no such object of its own; this attaches the raw `Element`
 * (`occurrence.element`), and you wrap it in a Cypress chainable yourself
 * with `cy.wrap(...)` when you need one.
 *
 * `analyze()` also writes one `Cypress.log()` entry per fail/cantTell rule
 * plus a trailing summary entry to the Command Log, matching the readable
 * per-violation logging other Cypress accessibility plugins provide out of
 * the box. See `_logFindings()` below for the full rationale (including why
 * this binding needed it added explicitly rather than getting it for free).
 *
 * Opt in to a picture of each element the scan flags with `.screenshots()`
 * (binding-base's option, see its README): each occurrence considered gets
 * a `screenshot` field, `{ path, box }` for the picture, a PNG Cypress saved
 * under its screenshots folder (in `surea11y/`, or in `dir` when given), or
 * `{ skipped }` saying why there is none. See `_captureScreenshots()`.
 *
 * Each question in the result (an occurrence whose own outcome is
 * cantTell) gets `howToCheck`, the steps that answer it, from
 * @surea11y/cypress/plugin in Node, when the plugin's config reached the
 * spec. See `_addStepsInNode()`.
 *
 * Register your own rule(s) for just this scan with `.withCustomRules()`
 * (surea11y's `engineOptions.customRules` escape hatch -- see surea11y's
 * docs/ENGINE_OPTIONS.md).
 *
 * Create one builder per scan. This is a mutable object with no reset
 * between analyze() calls: include()/exclude()/withRules()/disableRules()/
 * withTags()/disableTags()/options()/withCustomRules()/withPacks() all push
 * onto or merge into internal state that persists for the instance's
 * lifetime, so
 * calling one of them again before a second analyze() call accumulates on
 * top of the first scan's scope rather than replacing it (intentional for
 * "call include() several times for one scan" -- but a footgun if you hold
 * one instance across multiple assertions). reportOnly()/frames()/
 * elementRef()/screenshots()/withWcag()/withBestPractices() are the
 * exception: each call replaces the previous value.
 */
class A11yCoreBuilder extends A11yCoreBuilderBase {
  /** The same as the exported installInternalsHook(), as every binding's builder has it. */
  static installInternalsHook(win) {
    return installInternalsHook(win);
  }

  /** The same as the exported installListenerHook(). */
  static installListenerHook(win) {
    return installListenerHook(win);
  }

  /** The same as the exported installLiveRegionHook(). */
  static installLiveRegionHook(win) {
    return installLiveRegionHook(win);
  }

  /**
   * What the app's live regions were given since it loaded, as the
   * live-region hook recorded it, in order: `[{ text, politeness, time,
   * order, behindModal, selector }]`, each region named by its selector (and
   * `shadowHostSelectors` inside a shadow root; null for a region that has
   * since left the page). null where installLiveRegionHook() didn't run
   * before the app loaded. What the app made available to announce, not
   * what a screen reader said. A text given to a region behind an open
   * modal dialog, which assistive technology did not get, is listed only
   * with `{ includeBehindModal: true }`, marked `behindModal`. Reads the
   * app's window, as cy.window() gives it, and returns a chainable, as
   * analyze() does. Needs @surea11y/core 1.14.0 or later.
   * @param {{ includeBehindModal?: boolean }} [options]
   * @returns {Cypress.Chainable<Array<object>|null>}
   */
  static announcements(options) {
    return cy.window({ log: false }).then((win) => new A11yCoreBuilder()._announcementsIn(win, options));
  }

  /**
   * @param {{ url?: string }} [opts] `url` overrides the URL surea11y
   *   reports for the *top* frame's result (`result.url`) -- rarely needed;
   *   when omitted, surea11y falls back to the top window's own
   *   `document.location.href` itself (see surea11y's src/core.js). Each
   *   sub-frame (with `.frames(true)`) always reports its own URL this same
   *   way, regardless of this option.
   */
  constructor({ url } = {}) {
    super({ url });
  }

  /**
   * Overrides A11yCoreBuilderBase's default (which stringifies a live
   * runInPage/applicability function via toReconstructableSource() -- correct
   * for every sibling binding, since their drivers cross a real serialization
   * boundary). Cypress needs no such conversion: a live function defined in
   * the spec file is invoked directly, cross-realm, exactly like surea11y's
   * own built-in rules are -- see this class's own header comment.
   * A function-source string is still accepted too
   * (surea11y reconstructs it the same way its built-ins are
   * reconstructed), for parity with the sibling bindings' accepted input.
   */
  _normalizeCustomRule(rule) {
    return { ...rule };
  }

  /**
   * Core's HOOK_REASON_CODES, from @surea11y/core/how-to-check, for the
   * listener and live-region notes: binding-base can't load core in a
   * spec's bundle.
   */
  _hookReasonCodes() {
    return HOOK_REASON_CODES;
  }

  /** What _announcementsIn() runs in the app's window: core's own, from this bundle. */
  _coreGetAnnouncements() {
    return typeof getAnnouncements === 'function' ? getAnnouncements : null;
  }

  /** binding-base's way into a window, for _announcementsIn(): `fn` from its source, in `win`'s realm. */
  _evaluateInFrame(win, fn, args) {
    return Promise.resolve(evaluateInFrame(win, fn, args));
  }

  /**
   * Runs the scan and returns a Cypress chainable resolving to surea11y's
   * native result object (or `{ topFrame, frames }` when `.frames(true)`
   * was used). Do not `await` this -- use `.then()`, same as any other
   * `cy.*` command (see this class's own header comment).
   * @returns {Cypress.Chainable<object>} see surea11y's docs/OUTPUT_SCHEMA.md
   */
  analyze() {
    // .conditions() (binding-base 1.6.0) and .frames(true) can't be combined
    // yet; refused before any command.
    if (this._conditions) this._assertConditionsAlone();
    const scan = () => (this._conditions ? this._scanUnderConditionsCy() : this._scan());
    // .failGate(): the rules to leave out, worked out in Node by the plugin
    // from the scan's options; without the plugin, every rule runs.
    const gated = () => {
      this._failGateList = null;
      if (!this._failGate || !pluginRegistered()) return scan();
      return cy
        .task(FAIL_GATE_TASK, { engineOptions: this._optionsForNode(), packs: this._packSpecs || [] }, { log: false })
        .then((list) => {
          this._failGateList = Array.isArray(list) ? list : null;
          return scan();
        });
    };
    // withPacks() names modules; the plugin (src/plugin.js) prepares them in
    // Node and returns the script that registers them, before the scan.
    if (this._packSpecs && this._packSpecs.length) {
      return cy
        .task(TASK, { packs: this._packSpecs }, { log: false })
        .then((prepared) => {
          this._preparedPacks = prepared;
          return gated();
        });
    }
    return gated();
  }

  /**
   * binding-base's source of core's rule outcomes for failGate(): here, the
   * list the plugin worked out in Node for this scan. A browser bundle
   * can't require core's module for a project that may run an older core.
   */
  _ruleOutcomes() {
    const list = this._failGateList;
    return list ? { rulesWithoutFailOutcome: () => list.slice() } : null;
  }

  /** The scan's engine options as a task sends them to Node: custom rules' functions as their source. */
  _optionsForNode() {
    const { engineOptions } = this._buildEngineArgs();
    if (Array.isArray(engineOptions.customRules)) {
      engineOptions.customRules = engineOptions.customRules.map((rule) => {
        const sent = { ...rule };
        if (typeof rule.runInPage === 'function') sent.runInPage = toReconstructableSource(rule.runInPage);
        if (typeof rule.applicability === 'function') sent.applicability = toReconstructableSource(rule.applicability);
        return sent;
      });
    }
    return engineOptions;
  }

  /**
   * .conditions() in Cypress: the page as it is, then under each condition,
   * each scan a chain of Cypress commands, merged into one result
   * (binding-base's mergeConditionResults()). A width goes through
   * cy.viewport(), the height kept; a color scheme through the DevTools
   * protocol (Cypress.automation('remote:debugger:protocol') with
   * Emulation.setEmulatedMedia), so only in a Chromium-family browser:
   * elsewhere it is refused before any scan. Each condition sets both, from
   * the page as it was. At the end the viewport and the scheme go back to
   * what they were, set explicitly (light or dark), whether the system or
   * the test chose it; if the test fails on the way, the scheme is put back
   * too (Cypress resets the viewport itself between
   * tests). reportOnly() and the log entries apply to the merged result.
   * @returns {Cypress.Chainable<object>}
   */
  _scanUnderConditionsCy() {
    const conditions = this._conditions;
    if (!Cypress.isBrowser({ family: 'chromium' }) && conditions.some((c) => c.colorScheme)) {
      throw new Error(
        'A11yCoreBuilder.conditions(): a colorScheme needs a Chromium-family browser (Chrome, Edge, Electron), ' +
        'whose DevTools protocol can emulate it; this run is in ' + Cypress.browser.name + '.'
      );
    }
    const emulate = (value) =>
      Cypress.automation('remote:debugger:protocol', {
        command: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'prefers-color-scheme', value }] }
      });
    const runs = [];
    let saved = null;
    // The scheme the page had, which a condition without one, and the end of
    // the scans, go back to: 'light' or 'dark', never '' (which would hand
    // it back to the system, dark on a dark desktop).
    let baseScheme = 'light';
    let schemeSet = false;
    const scheme = (value) => {
      schemeSet = value !== baseScheme;
      return cy.wrap(emulate(value), { log: false });
    };
    cy.on('fail', (error) => {
      this._conditionScan = false;
      this._screenshotCondition = null;
      if (schemeSet) emulate(baseScheme).catch(() => {});
      throw error;
    });

    this._conditionScan = true;
    let chain = cy
      .window({ log: false })
      .then((win) => {
        saved = { width: win.innerWidth, height: win.innerHeight };
        baseScheme = win.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      })
      .then(() => this._scan())
      .then((result) => {
        runs.push({ condition: 'default', result });
      });
    for (const condition of conditions) {
      const label = conditionLabel(condition);
      chain = chain
        .then(() => {
          this._screenshotCondition = label;
          cy.viewport(condition.width || saved.width, saved.height, { log: false });
          if (condition.colorScheme) return scheme(condition.colorScheme);
          if (schemeSet) return scheme(baseScheme);
          return null;
        })
        .then(() => this._scan())
        .then((result) => {
          runs.push({ condition: label, result });
        });
    }
    return chain
      .then(() => {
        this._screenshotCondition = null;
        this._conditionScan = false;
        cy.viewport(saved.width, saved.height, { log: false });
        if (schemeSet) return scheme(baseScheme);
        return null;
      })
      .then(() => cy.window({ log: false }))
      .then((win) => {
        const result = this._applyReportOnly(mergeConditionResults(runs));
        this._logFindings(result, win);
        this._logScanGaps(result);
        return result;
      });
  }

  /**
   * In Cypress, a pack is named by its module (a package name, or a path from
   * the project root) rather than passed as an object: the spec runs in the
   * browser, where a pack can't be prepared. @surea11y/cypress/plugin, in
   * setupNodeEvents, prepares it in Node. Accumulates across calls.
   */
  withPacks(packs) {
    const list = Array.isArray(packs) ? packs : [packs];
    for (const spec of list) {
      if (typeof spec !== 'string' || !spec.trim()) {
        throw new Error(
          'A11yCoreBuilder.withPacks(): in Cypress, name each pack by its module (a package name, or a path from the project root); @surea11y/cypress/plugin prepares it in Node.'
        );
      }
    }
    this._packSpecs = (this._packSpecs || []).concat(list);
    return this;
  }

  /**
   * The rules a scan with this builder will run, from core's
   * getChecksForRunOnly(), worked out in Node by @surea11y/cypress/plugin.
   * A Cypress spec runs in the browser, so this returns a chainable
   * resolving to the list, as analyze() does.
   * @returns {Cypress.Chainable<object[]>}
   */
  plannedChecks() {
    return this._planned('checks');
  }

  /**
   * The criteria a scan with this builder will report in rulesResults, from
   * core's getRulesForRunOnly(), worked out in Node by the plugin. Returns a
   * chainable.
   * @returns {Cypress.Chainable<object[]>}
   */
  plannedCriteria() {
    return this._planned('criteria');
  }

  _planned(kind) {
    // A task's argument crosses into Node as JSON, so a custom rule's live
    // functions go as their source, which core rebuilds. With .failGate(),
    // the list it leaves out first, as analyze() does.
    const plan = () => {
      const { runOnly } = this._buildEngineArgs();
      const engineOptions = this._optionsForNode();
      return cy.task(PLANNED_TASK, { kind, runOnly, engineOptions, packs: this._packSpecs || [] }, { log: false });
    };
    this._failGateList = null;
    if (!this._failGate || !pluginRegistered()) return plan();
    return cy
      .task(FAIL_GATE_TASK, { engineOptions: this._optionsForNode(), packs: this._packSpecs || [] }, { log: false })
      .then((list) => {
        this._failGateList = Array.isArray(list) ? list : null;
        return plan();
      });
  }

  /** The packs' script the plugin returned for this scan, or null. */
  _packScript() {
    return this._preparedPacks ? this._preparedPacks.script : null;
  }

  _scan() {
    const { contextSelector, engineOptions, runOnly } = this._buildEngineArgs();
    if (this._preparedPacks) {
      const existing = Array.isArray(engineOptions.packs) ? engineOptions.packs : [];
      engineOptions.packs = existing.concat(this._preparedPacks.names);
    }

    // cy.window() gives a live reference to the AUT's real `window` -- see
    // this class's own header comment for why that alone isn't enough to
    // scan it correctly, and what _runInWindow() does about it. The scans
    // are synchronous DOM work. Each frame scanned is kept with its window
    // and the <iframe>s leading to it, so .screenshots() can picture its
    // elements through Cypress's own commands before reportOnly() trims the
    // results; without it, the results are finished at once.
    // The style sheets the page can't read, fetched in the page where their
    // server shares them, before the scan (core 1.14.0's preloadStyleSheets).
    // A time budget (engineOptions.timeBudgetMs, core 1.18.0) bounds the
    // whole scan, as core's runa11yCoreInPageAsync does: it counts from
    // before the fetching, which may take half of it, and the scan is given
    // what is left. The sheets given up on for it are put on the top
    // window's result (binding-base's _applyStyleSheetBudget()).
    const budget = readTimeBudget(engineOptions.timeBudgetMs);
    let started;
    return cy
      .window({ log: false })
      .then({ timeout: 10000 }, (win) => {
        started = Date.now();
        return this._preloadStyleSheets(win, budget === null ? undefined : started + budget / 2);
      })
      .then((sheets) => {
        if (sheets && sheets.length) {
          const given = Array.isArray(engineOptions.styleSheetTexts) ? engineOptions.styleSheetTexts : [];
          engineOptions.styleSheetTexts = given.concat(sheets.filter((s) => !given.some((g) => g && g.href === s.href)));
        }
        this._styleSheetBudget = null;
        if (budget !== null && this._fetchStyleSheets && typeof preloadStyleSheets === 'function') {
          // What is left, never 0, which core reads as no budget.
          const left = Math.max(budget - (Date.now() - started), MIN_BUDGET_MS);
          if (left < budget) engineOptions.timeBudgetMs = left;
          const notRead = sheets && Array.isArray(sheets.notRead) ? Array.from(sheets.notRead) : [];
          this._styleSheetBudget = { budget, notRead };
        }
        return this._scanWindow(contextSelector, engineOptions, runOnly);
      });
  }

  /**
   * The text of the style sheets `win` can't read (another origin's) that
   * their server shares (CORS), fetched in the page's own realm with core's
   * preloadStyleSheets(): a Cypress spec runs in the browser, so
   * a sheet whose server doesn't share it stays unread. [] with
   * fetchStyleSheets(false), or a core before 1.14.0.
   */
  _preloadStyleSheets(win, deadline) {
    if (!this._fetchStyleSheets || typeof preloadStyleSheets !== 'function') return [];
    return new Cypress.Promise((resolve) => {
      try {
        const inPage = win.eval('(' + preloadStyleSheets.toString() + ')');
        const options = deadline === undefined ? { timeoutMs: 5000 } : { timeoutMs: 5000, deadline };
        Promise.resolve(inPage(options)).then(resolve, () => resolve([]));
      } catch {
        resolve([]);
      }
    });
  }

  _scanWindow(contextSelector, engineOptions, runOnly) {
    return cy.window().then((win) => {
      const scans = [{ win, framePath: [], result: this._runPage(win, contextSelector, engineOptions, runOnly) }];
      // What the time budget did to the style sheets fetched for this scan.
      this._applyStyleSheetBudget(scans[0].result);
      if (this._scanFrames) this._collectFrames(win, engineOptions, runOnly, scans, [], contextSelector);

      const finish = () => {
        const results = scans.map((scan) => {
          if (!scan.win) return scan.failed;
          // Under .conditions(), the merged result is trimmed and logged.
          if (this._conditionScan) return scan.result;
          const result = this._applyReportOnly(scan.result);
          this._logFindings(result, scan.win);
          this._logScanGaps(result);
          return result;
        });
        const out = this._scanFrames ? { topFrame: results[0], frames: results.slice(1) } : results[0];
        return this._addStepsInNode(results.filter((r, i) => scans[i].win), out);
      };
      if (!this._screenshots) return finish();

      // A scan's max and file names count from its first frame.
      this._screenshotScan = { taken: 0, names: new Map() };
      let chain = cy.wrap(null, { log: false });
      for (const scan of scans) {
        if (scan.win) chain = chain.then(() => this._captureScreenshots(scan.result, scan.win, scan.framePath));
      }
      return chain.then(finish);
    });
  }

  /**
   * Gives each question (an occurrence whose own outcome is cantTell) the
   * steps a person takes to answer it, `howToCheck`, from core's
   * addHowToCheck() in Node, through @surea11y/cypress/plugin: a spec runs
   * in the browser, where binding-base's _applyReportOnly() can't load core
   * to add them. The packs given to withPacks() add their rules' steps. One
   * task for every frame of the scan, sent only the rules that have a
   * question, without the `element`s of .elementRef(true); the steps are put
   * on the result's own occurrences, which keep their elements.
   *
   * Only when the plugin is there: its config reached the spec (it returns
   * one from setupNodeEvents), or withPacks() just used its task. Without
   * it, or with nothing to ask about, `out` comes back as it is, with no
   * task, as before.
   * @param {object[]} results the scanned frames' results, changed in place
   * @param {*} out what analyze() resolves to
   */
  _addStepsInNode(results, out) {
    if (!this._preparedPacks && !pluginRegistered()) return out;
    const asked = [];
    const sent = [];
    for (const result of results) {
      if (!result || !Array.isArray(result.checksResults)) continue;
      const checks = result.checksResults.filter((check) =>
        check && Array.isArray(check.occurrences) &&
        check.occurrences.some((occ) => occ && !occ.howToCheck && occurrenceOutcome(check, occ) === 'cantTell'));
      if (!checks.length) continue;
      asked.push(checks);
      sent.push(forTask({
        engine: result.engine && { locale: result.engine.locale },
        overriddenBuiltinIds: result.overriddenBuiltinIds,
        checksResults: checks
      }));
    }
    if (!sent.length) return out;
    return cy
      .task(HOW_TO_CHECK_TASK, { results: sent, packs: this._packSpecs || [] }, { log: false })
      .then((answered) => {
        asked.forEach((checks, i) => {
          const back = answered && answered[i] && answered[i].checksResults;
          if (!Array.isArray(back)) return;
          checks.forEach((check, j) => {
            const occurrences = back[j] && back[j].occurrences;
            if (!Array.isArray(occurrences)) return;
            check.occurrences.forEach((occ, k) => {
              const how = occurrences[k] && occurrences[k].howToCheck;
              if (occ && how && !occ.howToCheck) occ.howToCheck = how;
            });
          });
        });
        return out;
      });
  }

  /**
   * binding-base's screenshots step for one scanned window, through
   * Cypress's own commands: binding-base's prepareElementScreenshot() gets
   * each element ready in the page (scrolled into view, the box drawn, where
   * it shows worked out), cy.screenshot() takes the viewport clipped to it,
   * and releaseElementScreenshot() puts the page back. Returns a chainable;
   * replaces the base class's Promise-based step, which awaits a picture
   * a queued Cypress command can't give.
   *
   * Each picture is a PNG Cypress writes under its screenshots folder, at
   * `<dir or surea11y>/element-<hash>.png`, named after where the element
   * is (binding-base's screenshotFileName()), overwritten from run to run;
   * the occurrence gets `{ path, box }` with the path Cypress reports.
   * There is no `{ buffer }` form: a spec runs in the browser. A failure in
   * the page (an <iframe> gone, an element that moved) is `capture-failed`
   * on the occurrences, but a cy.screenshot() that fails fails the test, as
   * any Cypress command does, before the page is put back.
   *
   * A finding made in a state the rule put the page in, and took it out of
   * before the browser painted (core's `data.details.evidenceState`, the
   * WCAG text spacing), gets a second picture with the page in that state,
   * on `stateScreenshots`, as binding-base's own step takes it:
   * `<dir or surea11y>/element-<hash>--text-spacing.png`. The pair counts
   * once against `max`; `states: false` takes only the first. Needs
   * binding-base 1.7.0 and core 1.15.0; with older ones, none is taken, or
   * it says `state-unavailable`.
   * @param {object} result one frame's scan result, changed in place
   * @param {Window} win the window it was scanned in
   * @param {Array<{ frame: Window, iframe: Element }>} [framePath] the
   *   <iframe>s leading to it from the app's window, outermost first
   * @returns {Cypress.Chainable}
   */
  _captureScreenshots(result, win, framePath = []) {
    const options = this._screenshots;
    if (!options || !result || !Array.isArray(result.checksResults)) return cy.wrap(result, { log: false });
    if (!this._screenshotScan) this._screenshotScan = { taken: 0, names: new Map() };

    return cy
      .wrap(null, { log: false })
      .then(() => screenshotFrameKey({ evaluateInFrame, framePath }).then(
        (key) => ({ key, error: null }),
        (e) => ({ key: framePath.map((_, i) => `frame-${i}`), error: (e && e.message) || String(e) })
      ))
      .then(({ key, error }) => {
        // Under .conditions(), the condition is in the file name, so it
        // doesn't overwrite the default scan's picture.
        if (this._screenshotCondition) key = key.concat(`condition:${this._screenshotCondition}`);
        const { elements, unlocated } = planScreenshots(result, { outcomes: options.outcomes, frameKey: key });
        for (const occurrence of unlocated) occurrence.screenshot = { skipped: 'no-element' };
        let chain = cy.wrap(null, { log: false });
        for (const element of elements) {
          chain = chain.then(() => this._screenshotElement(element, win, framePath, error));
        }
        return chain.then(() => result);
      });
  }

  /**
   * One element of _captureScreenshots(): its picture, or why there is none,
   * on each of its occurrences; then its pictures in the states its findings
   * were made in.
   */
  _screenshotElement(element, win, framePath, frameError) {
    const options = this._screenshots;
    const scan = this._screenshotScan;
    const give = (screenshot) => {
      for (const occurrence of element.occurrences) occurrence.screenshot = screenshot;
      return screenshot;
    };
    let chain;
    if (frameError) chain = cy.wrap(give({ skipped: 'capture-failed', error: frameError }), { log: false });
    else if (scan.taken >= options.max) chain = cy.wrap(give({ skipped: 'max-reached' }), { log: false });
    else {
      chain = this._pictureElement(element, win, framePath, () => this._screenshotName(element)).then((shot) => {
        if (shot.path) scan.taken += 1;
        return give(shot);
      });
    }
    return chain.then((shot) => this._screenshotElementInStates(element, win, framePath, frameError, shot));
  }

  /**
   * The element pictured as the page shows it now: `{ path, box }`, or
   * `{ skipped }`. binding-base's prepare gets it ready, cy.screenshot()
   * takes it, and its release puts the page back. `nameOf()` gives the
   * file's name, asked only for a picture taken. Returns a chainable.
   */
  _pictureElement(element, win, framePath, nameOf) {
    const options = this._screenshots;
    const token = screenshotToken();
    return cy
      .wrap(null, { log: false })
      .then(() => prepareElementScreenshot({ evaluateInFrame, frame: win, framePath, element, options, token }))
      .then((ready) => {
        if (ready.skipped) return ready.error ? { skipped: ready.skipped, error: ready.error } : { skipped: ready.skipped };
        let saved = null;
        return cy
          .screenshot(nameOf(), {
            capture: 'viewport',
            clip: { x: ready.clip.x, y: ready.clip.y, width: ready.clip.width, height: ready.clip.height },
            overwrite: true,
            log: false,
            onAfterScreenshot(_el, props) {
              saved = props.path;
            }
          })
          .then(() => releaseElementScreenshot({ evaluateInFrame, frame: win, framePath, token }))
          .then(() => ({ path: saved, box: ready.box, ...(ready.cropped ? { cropped: true } : {}) }));
      });
  }

  /**
   * The element's pictures in the states its findings were made in (core's
   * evidenceState, the WCAG text spacing), each on the occurrences made in
   * it as `stateScreenshots: [{ state, path, box }]`, or `{ state, skipped }`.
   * The state is applied in the scanned window, the element pictured as
   * _pictureElement() does, measured again in the state, and the state
   * taken off. Nothing with a binding-base older than 1.7.0, which plans no
   * states, or with `states: false`.
   */
  _screenshotElementInStates(element, win, framePath, frameError, shot) {
    const options = this._screenshots;
    const states = Array.isArray(element.states) ? element.states : [];
    if (!options.states || !states.length || typeof prepareStateScreenshot !== 'function') return cy.wrap(null, { log: false });
    const fn = typeof evidenceState === 'function' ? evidenceState : null;
    let chain = cy.wrap(null, { log: false });
    for (const state of states) {
      const give = (entry) => {
        const withState = { state, ...entry };
        for (const occurrence of element.occurrences) {
          if (evidenceStateOf(occurrence) === state) occurrence.stateScreenshots = [withState];
        }
      };
      chain = chain.then(() => {
        if (frameError) return give({ skipped: 'capture-failed', error: frameError });
        if (shot && shot.skipped === 'max-reached') return give({ skipped: 'max-reached' });
        const token = screenshotToken();
        return cy
          .wrap(null, { log: false })
          .then(() => prepareStateScreenshot({ evaluateInFrame, frame: win, evidenceState: fn, state, token }))
          .then((applied) => {
            if (applied.skipped) return give(applied.error ? { skipped: applied.skipped, error: applied.error } : { skipped: applied.skipped });
            const nameOf = () => this._screenshotName(element).replace(/[^/]+$/, (base) => stateScreenshotFileName(`${base}.png`, state).replace(/\.png$/, ''));
            return this._pictureElement(element, win, framePath, nameOf)
              .then((picture) => give(picture))
              .then(() => releaseStateScreenshot({ evaluateInFrame, frame: win, evidenceState: fn, token }));
          });
      });
    }
    return chain;
  }

  /**
   * The screenshot's name for cy.screenshot(), without `.png`: in `dir`, or
   * in `surea11y/`, as binding-base names the element. Two elements whose
   * hashes collide in one scan get their own files, the second with a number.
   */
  _screenshotName(element) {
    const names = this._screenshotScan.names;
    let name = element.name;
    for (let n = 2; names.has(name) && names.get(name) !== element.key; n++) {
      name = element.name.replace(/\.png$/, `-${n}.png`);
    }
    names.set(name, element.key);
    const folder = (this._screenshots.dir || SCREENSHOTS_FOLDER).replace(/[\\/]+$/, '');
    return `${folder}/${name.replace(/\.png$/, '')}`;
  }

  /**
   * Emits Cypress Command Log entries for this result's fail/cantTell
   * findings -- matching the readable per-violation logging other Cypress
   * accessibility plugins provide out of the box (one log entry per
   * violated rule, `message: '<id> on N Node(s)'`, followed by a trailing
   * summary entry). Before this method existed, `analyze()`'s only
   * command-log trace was a bare `window`/`then` step -- a real,
   * user-noticed gap found by comparing this project's own
   * `surea11y.cy.ts` spec side-by-side with another accessibility plugin's
   * spec in a consuming project: that plugin's Command Log named every
   * violated rule and node count inline; surea11y's showed nothing beyond
   * whatever `cy.task(...)` the test itself happened to add, plus Chai's own
   * truncated `Array(12)` failure message on assertion failure.
   *
   * Named `'surea11y error!'` / `'surea11y violation summary'` -- distinct
   * from other plugins' similarly-shaped log entry names so the two are
   * tell-apart-able at a glance in a Command Log where both bindings'
   * specs run side by side (as they do in at least one consuming project),
   * while staying visually parallel enough to read as "the same kind of
   * thing".
   *
   * One log entry per RULE, not per occurrence, since a single rule can flag
   * several elements at once (hence "on N Nodes"). A rule can also report
   * zero occurrences: a thrown rule surfaces as `outcome: 'cantTell'` with
   * `occurrences: []` and `error` set (see
   * `../surea11y/docs/OUTPUT_SCHEMA.md`) -- `formatFailures()` already
   * special-cases this (falls back to `error`/`title` instead of an
   * occurrence-derived message), and this method mirrors that same fallback
   * so the two stay consistent with each other.
   *
   * `$el` holds the occurrences' elements, each looked up from
   * `win.document` (not jQuery's default, the top AUT document, which would
   * silently mis-highlight or fail to highlight a sub-frame's own
   * occurrences when called from `_collectFrames()` below for a
   * `.frames(true)` scan) and through its shadow hosts, since an
   * occurrence's `selector` inside a shadow tree holds only inside its
   * shadow root.
   *
   * Runs unconditionally inside `analyze()` (not opt-in). Purely additive
   * to the Command Log; never touches the returned result object or throws,
   * so it can't change any existing assertion's pass/fail outcome.
   *
   * @param {object} result one result object (`{ checksResults, ... }`) --
   *   either `topFrame` or one entry of `frames`, never the outer
   *   `{ topFrame, frames }` wrapper.
   * @param {Window} win the window that result was scanned from, used only
   *   to scope `$el` resolution to the right document.
   */
  _logFindings(result, win) {
    const relevant = result.checksResults.filter((r) => r.outcome === 'fail' || r.outcome === 'cantTell');
    if (!relevant.length) return;

    for (const check of relevant) {
      const n = check.occurrences.length;
      // Each occurrence is looked up on its own, through its shadow hosts
      // when it has any (see _attachElementRefs()).
      const elements = check.occurrences
        .map((o) => queryOccurrenceElement(o.selector, o.shadowHostSelectors, win.document))
        .filter(Boolean);
      // Same "no occurrences -- fall back to error/title" case formatFailures()
      // handles (see its own comment) -- a thrown rule has nothing else to
      // point at.
      const detail = n ? `on ${n} Node${n === 1 ? '' : 's'}` : (check.error || check.title);

      Cypress.log({
        $el: elements.length ? Cypress.$(elements) : undefined,
        name: 'surea11y error!',
        consoleProps: () => check,
        message: `${check.ruleId} (${check.severity}): ${detail}`,
      });
    }

    Cypress.log({
      name: 'surea11y violation summary',
      message: `${relevant.length} accessibility issue${relevant.length === 1 ? '' : 's'} ${relevant.length === 1 ? 'was' : 'were'} detected`,
    });
  }

  /**
   * Emits one `'surea11y scan gap'` Command Log entry for each thing this
   * result says the scan left out (binding-base's getScanGaps()): an
   * include() scope that matched no element, so nothing was scanned (since
   * @surea11y/core 1.10.0), part of a multi-selector scope that matched
   * nothing, a custom rule the engine did not run, or a pack the page did
   * not run. Without it such a scan logs nothing, and reads in the Command
   * Log like a clean one. Then a `'surea11y scan note'` entry for each hook
   * note of getScanNotes() (`internals-hook`, `listener-hook`,
   * `live-region-hook`), each once per builder.
   *
   * Like _logFindings(), purely additive: it never changes the result or
   * throws.
   *
   * @param {object} result one result object, never the `{ topFrame, frames }` wrapper
   */
  _logScanGaps(result) {
    for (const gap of getScanGaps(result)) {
      Cypress.log({
        name: 'surea11y scan gap',
        consoleProps: () => gap,
        message: gap.message,
      });
    }
    // Each hook note, once per builder: custom elements the internals hook
    // would have let the engine read, and findings the listener or
    // live-region hook would have decided (core's HOOK_REASON_CODES, see
    // _hookReasonCodes()).
    const notes = getScanNotes(result, { hookReasonCodes: this._hookReasonCodes() })
      .filter((n) => HOOK_NOTES.includes(n.kind) && !this._saidNotes.has(n.kind));
    for (const note of notes) {
      this._saidNotes.add(note.kind);
      Cypress.log({
        name: 'surea11y scan note',
        consoleProps: () => note,
        message: note.message,
      });
    }
  }

  /**
   * Reconstructs runa11yCoreInPage's source inside `win`'s own realm (via
   * `win.eval`) and runs it there -- see this class's own header comment for
   * why `.call(win, ...)` alone would silently scan
   * the wrong document.
   */
  /**
   * Scans the app under test. Cypress shows it in an iframe of its runner,
   * where core reads a document as no page of its own, so the rules about
   * the page (its title, language, main landmark, ...) would not apply:
   * engineOptions.topLevelDocument says it is the page. A core that doesn't
   * know the option ignores it, unless strictOptions refuses it, and then
   * it is scanned without it, as before.
   */
  _runPage(win, contextSelector, engineOptions, runOnly) {
    const eo = engineOptions && typeof engineOptions === 'object' ? engineOptions : {};
    if ('topLevelDocument' in eo) return this._runInWindow(win, this._url, contextSelector, engineOptions, runOnly);
    try {
      return this._runInWindow(win, this._url, contextSelector, { ...eo, topLevelDocument: true }, runOnly);
    } catch (e) {
      const refused = e && e.code === 'INVALID_ENGINE_OPTIONS'
        && (Array.isArray(e.problems) ? e.problems.some((p) => p && p.path === 'topLevelDocument') : /topLevelDocument/.test(e.message));
      if (!refused) throw e;
      return this._runInWindow(win, this._url, contextSelector, engineOptions, runOnly);
    }
  }

  _runInWindow(win, url, contextSelector, engineOptions, runOnly) {
    // withPacks()'s packs, registered in this window before the scan names
    // them in engineOptions.packs.
    const packScript = this._packScript();
    if (packScript) win.eval(packScript);
    const result = engineIn(win)(url, contextSelector, engineOptions, runOnly);
    return this._elementRef ? this._attachElementRefs(win, result) : result;
  }

  /**
   * Depth-first walk of every `<iframe>` reachable from `win`, pushing one
   * entry per frame onto the flat `out` array: `{ win, framePath, result }`
   * for a frame scanned, `{ failed }` for one that couldn't be (topFrame is
   * not included -- that's returned separately by analyze()). A cross-origin frame's
   * `contentWindow.document` throws a real SecurityError (verified against a
   * real cross-origin page); caught here and
   * reported as `{ url, error }` using the iframe's own `src` attribute
   * (always readable, it's just a DOM attribute on the accessible parent
   * document) rather than the frame's own location, which is exactly what's
   * blocked.
   *
   * Every sub-frame is scanned whole: include() scopes the top frame only,
   * as @surea11y/core's own runa11yCoreAcrossFrames does. Since core
   * 1.10.0 a contextSelector that matches nothing scans nothing, so passing
   * the top frame's selectors down would leave a frame unscanned whenever
   * they name elements of the top document (and before 1.10.0 they were
   * silently ignored there, so the frame was scanned whole anyway).
   *
   * Each frame is read as core's own scan across frames reads it
   * (binding-base's frames helpers): one the page doesn't show, that is
   * excluded or (a frame of the top page) outside include()'s roots, or
   * that shows nothing, or that an open modal dialog covers, is left out
   * with its frames; one under aria-hidden is scanned with
   * embeddedAriaHidden, one under inert with embeddedInert, and so are their
   * frames. <frame>s and frames in open shadow roots are found too.
   *
   * @param {string|string[]|null} [contextSelector] include()'s selectors,
   *   for the frames of the top page
   * @param {{ ariaHidden?: boolean, inert?: boolean }|null} [above] what the
   *   frame this one is in is under
   */
  _collectFrames(win, engineOptions, runOnly, out, framePath, contextSelector = null, above = null) {
    const policy = typeof readFrameElement === 'function';
    const iframeEls = policy ? findFrameElements(win.document) : win.document.querySelectorAll('iframe');
    const readingOptions = policy ? frameReadingOptions(engineOptions, contextSelector, framePath.length === 0) : null;
    for (const el of iframeEls) {
      const reading = policy ? readFrameElement(el, readingOptions) : {};
      if (reading.skipped) continue;
      const under = inheritFrameReading(above, reading);
      let childWin = null;
      let accessError = null;
      try {
        childWin = el.contentWindow;
        void childWin.document; // force the SecurityError here, not deeper inside _runInWindow
      } catch (e) {
        accessError = e;
      }

      if (accessError) {
        out.push({
          failed: {
            url: el.getAttribute('src') || null,
            error: 'Cross-origin iframe: contentDocument is not accessible from Cypress spec code ' +
              '(browser same-origin policy). ' + (accessError.message || String(accessError))
          }
        });
        continue;
      }

      if (policy && isFrameDocumentEmpty(childWin.document)) continue;

      // The <iframe>s leading to this frame, for .screenshots() to place its
      // elements on the app's page.
      const childPath = framePath.concat({ frame: win, iframe: el });
      const childOptions = policy ? frameEngineOptions(engineOptions, under) : engineOptions;
      try {
        // pageUrl: null -- let surea11y self-detect each frame's own URL
        // via its own document.location.href fallback (see src/core.js),
        // rather than this binding re-deriving it itself. reportOnly() and
        // the Command Log entries come after, in _scan(), with childWin --
        // see _logFindings()'s own comment on why $el must be scoped to the
        // frame that was actually scanned.
        out.push({ win: childWin, framePath: childPath, result: this._runInWindow(childWin, null, null, childOptions, runOnly) });
      } catch (e) {
        out.push({
          failed: {
            url: (childWin.location && childWin.location.href) || null,
            error: (e && e.message) || String(e)
          }
        });
        continue;
      }

      this._collectFrames(childWin, engineOptions, runOnly, out, childPath, null, under);
    }
  }

  /**
   * Resolves each occurrence to a live DOM Element, scoped to win's own
   * document and through any shadow hosts. Mutates and
   * returns the same result object -- it's a fresh object from this scan,
   * not shared external state.
   */
  _attachElementRefs(win, result) {
    if (!Array.isArray(result.checksResults)) return result;
    for (const check of result.checksResults) {
      if (!Array.isArray(check.occurrences) || !check.occurrences.length) continue;
      for (const occurrence of check.occurrences) {
        // Most occurrences carry a concrete element selector, but a
        // page-wide finding with no single target element (e.g. some
        // manual/cantTell rules) can carry "" -- not every occurrence
        // resolves to one element, so element is null then. Since
        // @surea11y/core 1.10.0 an occurrence inside a shadow tree carries
        // shadowHostSelectors, and its selector holds only inside the last
        // host's shadow root: looking it up in the document would find
        // another element, or none. queryOccurrenceElement() walks the
        // hosts first, and returns null for "" or a missing element.
        occurrence.element = queryOccurrenceElement(occurrence.selector, occurrence.shadowHostSelectors, win.document);
      }
    }
    return result;
  }
}

module.exports = { A11yCoreBuilder, installInternalsHook, installListenerHook, installLiveRegionHook };
