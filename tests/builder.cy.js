'use strict';

const { A11yCoreBuilder, formatFailures, getScanGaps, getScanNotes, installInternalsHook, installListenerHook, installLiveRegionHook } = require('../src/index.js');
const { leaningFailures, occurrenceOutcome, runa11yCoreInPage } = require('@surea11y/core');

// How .frames(true) reads frames as core does needs binding-base's frames
// helpers and a core that takes engineOptions.embeddedAriaHidden; `it` when
// both are there, `it.skip` otherwise.
const itWithFramePolicy = (() => {
  if (typeof require('@surea11y/binding-base').readFrameElement !== 'function') return it.skip;
  try {
    runa11yCoreInPage(null, null, { embeddedAriaHidden: true, strictOptions: true }, ['img-alt-present']);
    return it;
  } catch {
    return it.skip;
  }
})();

// Shared across the customRules tests below -- reported outcome depends on
// whether ctx.document has a .my-widget element. Unlike every sibling
// binding, runInPage can be a real, LIVE function here -- no
// page.evaluate()-style JSON boundary to cross.
const MY_ORG_CUSTOM_RULE = {
  id: 'my-org-custom-rule',
  meta: { title: 'My custom rule', tags: ['custom'], defaultSeverity: 'serious' },
  runInPage(ctx) {
    const el = ctx.document.querySelector('.my-widget');
    return el ? { outcome: 'fail', occurrences: [{ __node: el }] } : { outcome: 'notApplicable', occurrences: [] };
  }
};

// Same rule, but pre-stringified -- proves a function-source string (the
// only form the sibling bindings accept) still works here too.
const MY_ORG_CUSTOM_RULE_STRING = {
  id: 'my-org-custom-rule',
  meta: { title: 'My custom rule', tags: ['custom'], defaultSeverity: 'serious' },
  runInPage: (function (ctx) {
    const el = ctx.document.querySelector('.my-widget');
    return el ? { outcome: 'fail', occurrences: [{ __node: el }] } : { outcome: 'notApplicable', occurrences: [] };
  }).toString()
};

// A second, distinct rule ID -- proves withCustomRules() can register more
// than one rule at once (array form) and accumulates across calls.
const SECOND_CUSTOM_RULE = {
  id: 'my-org-second-custom-rule',
  meta: { title: 'My second custom rule', tags: ['custom'] },
  runInPage(ctx) {
    const el = ctx.document.querySelector('.my-other-widget');
    return el ? { outcome: 'fail', occurrences: [{ __node: el }] } : { outcome: 'notApplicable', occurrences: [] };
  }
};

// Exercises the optional `applicability` field. When applicability returns
// false, surea11y reports 'notApplicable' WITHOUT ever invoking runInPage;
// runInPage here always reports 'pass' so the two outcomes are unambiguous
// proof of which path ran.
const CUSTOM_RULE_WITH_APPLICABILITY = {
  id: 'my-org-conditional-custom-rule',
  meta: { title: 'Conditional custom rule', tags: ['custom'] },
  applicability(ctx) {
    return !!ctx.document.querySelector('.applicability-gate');
  },
  runInPage() {
    return { outcome: 'pass', occurrences: [] };
  }
};

describe('A11yCoreBuilder', () => {
  it('analyze() scans the AUT and returns surea11y\'s native result shape -- not the Cypress runner\'s own chrome', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().analyze().then((results) => {
      expect(results.checksResults).to.be.an('array');
      // Proves this really scanned the fixture page, not some other
      // document -- the single most important claim this whole binding
      // rests on.
      expect(results.title).to.equal('basic scan fixture');

      const fails = results.checksResults.filter((r) => r.outcome === 'fail');
      expect(fails.some((r) => r.ruleId === 'button-name-present')).to.be.true;
      expect(fails.some((r) => r.ruleId === 'img-alt-present')).to.be.true;
    });
  });

  it('include() scopes the scan to one region', () => {
    cy.visit('cypress/fixtures/regions-scope-b-pass.html');

    new A11yCoreBuilder().include('#b').analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(rule.outcome).to.equal('pass');
    });
  });

  it('include() called twice scans the union of both regions', () => {
    cy.visit('cypress/fixtures/regions-union-two.html');

    new A11yCoreBuilder().include('#a').include('#b').analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(rule.outcome).to.equal('fail');
      expect(rule.occurrences).to.have.length(2); // #a and #b's images, not #c's
    });
  });

  it('scoping methods (include/exclude/withRules/etc.) accumulate across analyze() calls on the same instance -- create one builder per scan', () => {
    cy.visit('cypress/fixtures/regions-union-two.html');

    // The builder is a mutable object with no reset between analyze() calls.
    // Intentional for "call include() multiple times within ONE scan" (see
    // the test above), but the same accumulation applies across separate
    // analyze() calls if you reuse an instance -- documented here as a
    // known, tested behavior. See README.md's own note.
    const builder = new A11yCoreBuilder();
    builder.include('#a').analyze().then((first) => {
      const firstRule = first.checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(firstRule.occurrences.map((o) => o.selector)).to.deep.equal(['#a > img']);

      builder.include('#b').analyze().then((second) => { // scope is now #a AND #b, not just #b
        const secondRule = second.checksResults.find((r) => r.ruleId === 'img-alt-present');
        expect(secondRule.occurrences.map((o) => o.selector)).to.deep.equal(['#a > img', '#b > img']);
      });
    });
  });

  it('reportOnly()/frames()/elementRef() overwrite on repeated calls, unlike the accumulating scoping methods above', () => {
    cy.visit('cypress/fixtures/basic.html');

    const builder = new A11yCoreBuilder().reportOnly(['fail']);
    builder.analyze().then(() => {
      // Calling reportOnly() again REPLACES the previous outcomes list
      // rather than merging with it -- unlike include()/withRules()/etc.
      builder.reportOnly(['pass']).analyze().then((results) => {
        expect(results.checksResults.length).to.be.greaterThan(0);
        expect(results.checksResults.every((r) => r.outcome === 'pass')).to.be.true;
      });
    });
  });

  it('exclude() skips elements inside the excluded subtree', () => {
    cy.visit('cypress/fixtures/exclude.html');

    new A11yCoreBuilder().exclude('#excluded').analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(rule.outcome).to.equal('pass');
    });
  });

  it('include() and exclude() combined -- scoped to a region, minus a sub-part of it', () => {
    cy.visit('cypress/fixtures/include-exclude-combined.html');

    new A11yCoreBuilder().include('#scope').exclude('#excluded').analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(rule.outcome).to.equal('fail');
      expect(rule.occurrences.map((o) => o.selector)).to.deep.equal(['#scope > img']);
    });
  });

  it('disableRules() removes a rule from the result entirely', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().disableRules(['button-name-present']).analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'button-name-present');
      expect(rule).to.be.undefined;
    });
  });

  it('withRules() only runs the given rule IDs', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().withRules(['img-alt-present']).analyze().then((results) => {
      expect(results.checksResults.map((r) => r.ruleId)).to.deep.equal(['img-alt-present']);
    });
  });

  it('withRules() and disableRules() combined on the same rule ID -- disableRules wins', () => {
    cy.visit('cypress/fixtures/basic.html');

    // surea11y applies excludeRuleIds *after* includeRuleIds (see
    // ../surea11y/docs/ENGINE_OPTIONS.md).
    new A11yCoreBuilder()
      .withRules(['img-alt-present', 'button-name-present'])
      .disableRules(['img-alt-present'])
      .analyze()
      .then((results) => {
        expect(results.checksResults.map((r) => r.ruleId)).to.deep.equal(['button-name-present']);
      });
  });

  it('disableTags() never runs rules carrying any of the given tags', () => {
    cy.visit('cypress/fixtures/basic.html');

    // button-name-present carries wcag412 -- disabling that tag removes it.
    new A11yCoreBuilder().disableTags(['wcag412']).analyze().then((results) => {
      expect(results.checksResults.some((r) => r.ruleId === 'button-name-present')).to.be.false;
    });
  });

  it('withTags() only runs rules carrying at least one of the given tags', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().withTags(['wcag412']).analyze().then((results) => {
      expect(results.checksResults.length).to.be.greaterThan(0);
      expect(results.checksResults.some((r) => r.ruleId === 'button-name-present')).to.be.true;
    });
  });

  it('withTags() and disableTags() combined on the same tag -- disableTags wins, leaving nothing', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().withTags(['wcag412']).disableTags(['wcag412']).analyze().then((results) => {
      expect(results.checksResults).to.deep.equal([]);
    });
  });

  it('withRules() and withTags() combined require BOTH to match (surea11y\'s default "and" includeMode)', () => {
    cy.visit('cypress/fixtures/basic.html');

    // img-alt-present doesn't carry wcag412, so this combination yields
    // nothing even though img-alt-present alone matches withRules() and
    // button-name-present alone matches wcag412.
    new A11yCoreBuilder()
      .withRules(['img-alt-present'])
      .withTags(['wcag412'])
      .analyze()
      .then((results) => {
        expect(results.checksResults).to.deep.equal([]);
      });
  });

  it('options() merges into engineOptions and is actually applied', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().options({ locale: 'fr' }).analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'button-name-present');
      expect(rule, 'button-name-present should be present in the result').to.exist;
      // Each result echoes back the *resolved* engineOptions it actually ran
      // under (see surea11y's docs/OUTPUT_SCHEMA.md).
      expect(rule.engineOptions.locale).to.equal('fr');
    });
  });

  it('options({ customRules }) registers a runtime custom rule via surea11y\'s engineOptions passthrough', () => {
    cy.visit('cypress/fixtures/custom-widget-single.html');

    new A11yCoreBuilder().options({ customRules: [MY_ORG_CUSTOM_RULE] }).analyze().then((results) => {
      const custom = results.checksResults.find((r) => r.ruleId === 'my-org-custom-rule');
      expect(custom, 'custom rule should appear in checksResults like a built-in rule').to.exist;
      expect(custom.outcome).to.equal('fail');
      expect(custom.occurrences[0].selector).to.equal('html > body > div');
    });
  });

  it('withCustomRules() registers a runtime custom rule from a live function -- no stringification needed, unlike every sibling binding', () => {
    cy.visit('cypress/fixtures/custom-widget-single.html');

    new A11yCoreBuilder().withCustomRules(MY_ORG_CUSTOM_RULE).analyze().then((results) => {
      const custom = results.checksResults.find((r) => r.ruleId === 'my-org-custom-rule');
      expect(custom, 'custom rule should appear in checksResults like a built-in rule').to.exist;
      expect(custom.outcome).to.equal('fail');
      expect(custom.occurrences[0].selector).to.equal('html > body > div');
    });
  });

  it('withCustomRules() still accepts an already-stringified runInPage, same as every sibling binding requires', () => {
    cy.visit('cypress/fixtures/custom-widget.html');

    new A11yCoreBuilder().withCustomRules(MY_ORG_CUSTOM_RULE_STRING).analyze().then((results) => {
      const custom = results.checksResults.find((r) => r.ruleId === 'my-org-custom-rule');
      expect(custom.outcome).to.equal('fail');
    });
  });

  it('withCustomRules() accepts an array to register multiple rules in one call', () => {
    cy.visit('cypress/fixtures/custom-widget.html');

    new A11yCoreBuilder().withCustomRules([MY_ORG_CUSTOM_RULE, SECOND_CUSTOM_RULE]).analyze().then((results) => {
      expect(results.checksResults.find((r) => r.ruleId === 'my-org-custom-rule').outcome).to.equal('fail');
      expect(results.checksResults.find((r) => r.ruleId === 'my-org-second-custom-rule').outcome).to.equal('fail');
    });
  });

  it('withCustomRules() accumulates across repeated calls, like withRules()/withTags()', () => {
    cy.visit('cypress/fixtures/custom-widget.html');

    new A11yCoreBuilder()
      .withCustomRules(MY_ORG_CUSTOM_RULE)
      .withCustomRules(SECOND_CUSTOM_RULE) // adds a second rule, doesn't replace the first
      .analyze()
      .then((results) => {
        expect(results.checksResults.find((r) => r.ruleId === 'my-org-custom-rule').outcome).to.equal('fail');
        expect(results.checksResults.find((r) => r.ruleId === 'my-org-second-custom-rule').outcome).to.equal('fail');
      });
  });

  it('withCustomRules() composes with a raw options({ customRules }) call rather than clobbering it', () => {
    cy.visit('cypress/fixtures/custom-widget.html');

    new A11yCoreBuilder()
      .options({ customRules: [MY_ORG_CUSTOM_RULE] })
      .withCustomRules(SECOND_CUSTOM_RULE)
      .analyze()
      .then((results) => {
        expect(results.checksResults.find((r) => r.ruleId === 'my-org-custom-rule').outcome).to.equal('fail');
        expect(results.checksResults.find((r) => r.ruleId === 'my-org-second-custom-rule').outcome).to.equal('fail');
      });
  });

  it('withCustomRules() converts respects a live applicability function\'s true/false result', () => {
    cy.visit('cypress/fixtures/custom-widget.html');
    new A11yCoreBuilder().withCustomRules(CUSTOM_RULE_WITH_APPLICABILITY).analyze().then((results) => {
      expect(results.checksResults.find((r) => r.ruleId === 'my-org-conditional-custom-rule').outcome).to.equal('pass');
    });
  });

  it('withCustomRules() applicability returning false reports notApplicable without invoking runInPage', () => {
    cy.visit('cypress/fixtures/custom-widget-no-gate.html');
    new A11yCoreBuilder().withCustomRules(CUSTOM_RULE_WITH_APPLICABILITY).analyze().then((results) => {
      expect(results.checksResults.find((r) => r.ruleId === 'my-org-conditional-custom-rule').outcome).to.equal('notApplicable');
    });
  });

  it('withCustomRules() throws synchronously on a missing/empty id, instead of failing silently deep in the page', () => {
    expect(() => new A11yCoreBuilder().withCustomRules({ runInPage: () => ({}) }))
      .to.throw('requires a non-empty string');
    expect(() => new A11yCoreBuilder().withCustomRules({ id: '', runInPage: () => ({}) }))
      .to.throw('requires a non-empty string');
  });

  it('withCustomRules() throws synchronously when runInPage is missing or not a function/string', () => {
    expect(() => new A11yCoreBuilder().withCustomRules({ id: 'no-run-fn' }))
      .to.throw('requires a `runInPage` function or function-source string');
    expect(() => new A11yCoreBuilder().withCustomRules({ id: 'bad-run-fn', runInPage: 123 }))
      .to.throw('requires a `runInPage` function or function-source string');
    expect(() => new A11yCoreBuilder().withCustomRules({ id: 'empty-run-fn', runInPage: '' }))
      .to.throw('requires a `runInPage` function or function-source string');
  });

  it('withCustomRules() throws synchronously when applicability is provided but not a function/string', () => {
    expect(() => new A11yCoreBuilder().withCustomRules({
      id: 'bad-applicability',
      runInPage: () => ({}),
      applicability: 123
    })).to.throw('`applicability` must be a function or function-source string');
  });

  it('withCustomRules() rejects the whole call (no partial registration) when one descriptor in an array is invalid', () => {
    const builder = new A11yCoreBuilder();
    expect(() => builder.withCustomRules([MY_ORG_CUSTOM_RULE, { id: '', runInPage: () => ({}) }]))
      .to.throw('requires a non-empty string');
    expect(builder._customRules).to.have.length(0);
  });

  // Since @surea11y/core 1.10.0 the engine throws for scan input it can't
  // use, with a `code` on the error. The scan runs in the AUT's realm, but
  // the error object reaches the spec as thrown, `code` included. Each
  // test catches the failure with cy.on('fail') and returns false so the
  // expected error doesn't fail it; done() proves the handler ran.
  describe('engine errors', () => {
    it('withTags() naming no tag the engine knows fails the scan with code INVALID_RUN_ONLY', (done) => {
      cy.visit('cypress/fixtures/basic.html');
      cy.on('fail', (err) => {
        expect(err.code).to.equal('INVALID_RUN_ONLY');
        done();
        return false;
      });
      new A11yCoreBuilder().withTags(['wcag2.2aa']).analyze();
    });

    it('withRules() naming no rule the engine knows fails the scan with code INVALID_RUN_ONLY', (done) => {
      cy.visit('cypress/fixtures/basic.html');
      cy.on('fail', (err) => {
        expect(err.code).to.equal('INVALID_RUN_ONLY');
        done();
        return false;
      });
      new A11yCoreBuilder().withRules(['img-alt-presnet']).analyze();
    });

    it('include() with a selector the browser cannot parse fails the scan with code INVALID_CONTEXT_SELECTOR', (done) => {
      cy.visit('cypress/fixtures/basic.html');
      cy.on('fail', (err) => {
        expect(err.code).to.equal('INVALID_CONTEXT_SELECTOR');
        expect(err.selector).to.equal('#a[');
        done();
        return false;
      });
      new A11yCoreBuilder().include('#a[').analyze();
    });

    it('withTags()/withRules() throw at the call, with code INVALID_RUN_ONLY, for a value that is not a non-empty string', () => {
      for (const call of [
        () => new A11yCoreBuilder().withTags(undefined),
        () => new A11yCoreBuilder().withRules(''),
        () => new A11yCoreBuilder().disableTags([null]),
        () => new A11yCoreBuilder().disableRules(['  '])
      ]) {
        let err = null;
        try { call(); } catch (e) { err = e; }
        expect(err, 'expected the call to throw').to.be.instanceOf(TypeError);
        expect(err.code).to.equal('INVALID_RUN_ONLY');
      }
    });
  });

  it('reportOnly() filters checksResults down to the given outcomes', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().reportOnly(['fail']).analyze().then((results) => {
      expect(results.checksResults.length).to.be.greaterThan(0);
      expect(results.checksResults.every((r) => r.outcome === 'fail')).to.be.true;
      expect(results.checksResults.some((r) => r.ruleId === 'button-name-present')).to.be.true;
    });
  });

  it('reportOnly() rejects an invalid outcome value', () => {
    expect(() => new A11yCoreBuilder().reportOnly(['nope'])).to.throw('invalid outcome "nope"');
  });

  it('elementRef(true) attaches a live, usable DOM Element to each fail/cantTell occurrence', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().elementRef(true).analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(rule.outcome).to.equal('fail');
      const [occurrence] = rule.occurrences;
      expect(occurrence.element, 'occurrence should carry a live Element').to.exist;
      expect(occurrence.element.id).to.equal('pic');
      // Prove it's usable via cy.wrap(), the idiomatic Cypress way to act on
      // a raw element handed back by a plugin.
      cy.wrap(occurrence.element).should('have.id', 'pic');
    });
  });

  it('reportOnly() and elementRef(true) combined -- surviving occurrences still carry a usable Element', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().reportOnly(['fail']).elementRef(true).analyze().then((results) => {
      expect(results.checksResults.every((r) => r.outcome === 'fail')).to.be.true;
      const rule = results.checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(rule.occurrences[0].element.id).to.equal('pic');
    });
  });

  it('elementRef(true) leaves element null for an occurrence with no resolvable selector, instead of throwing', () => {
    cy.visit('cypress/fixtures/manual-rule-only.html');

    // contrast-enhanced can report a page-wide occurrence with
    // selector: "" (no single target element) -- confirms .elementRef(true)
    // doesn't crash calling querySelector("") on it (an invalid CSS
    // selector) and instead leaves element null.
    new A11yCoreBuilder().elementRef(true).analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'contrast-enhanced');
      expect(rule, 'expected contrast-enhanced to be present on this fixture').to.exist;
      const occurrence = rule.occurrences.find((o) => o.selector === '');
      expect(occurrence, 'expected an occurrence with an empty selector on this page').to.exist;
      expect(occurrence.element).to.equal(null);
    });
  });

  it('elementRef(true) finds an occurrence inside a shadow tree through its shadow host, not the light-DOM element its selector also matches', () => {
    cy.visit('cypress/fixtures/shadow-dom.html');

    new A11yCoreBuilder().withRules(['img-alt-present']).elementRef(true).analyze().then((results) => {
      const rule = results.checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(rule.outcome).to.equal('fail');
      expect(rule.occurrences).to.have.length(1);
      const [occurrence] = rule.occurrences;
      expect(occurrence.shadowHostSelectors).to.deep.equal(['#card']);
      expect(occurrence.element, 'occurrence should carry a live Element').to.exist;
      // The image without alt is the one inside <photo-card>'s shadow root;
      // the page's own image (which has alt) matches the same selector in
      // the document.
      expect(occurrence.element.getRootNode().host.id).to.equal('card');
      expect(occurrence.element.hasAttribute('alt')).to.be.false;
    });
  });

  // The app under test runs in an iframe of Cypress's runner; it is still
  // the page, judged by the rules about the page. Needs a core that takes
  // engineOptions.topLevelDocument.
  const itWithTopLevelDocument = (() => {
    try {
      runa11yCoreInPage(null, null, { topLevelDocument: true, strictOptions: true }, ['img-alt-present']);
      return it;
    } catch {
      return it.skip;
    }
  })();

  itWithTopLevelDocument('the app under test is the page: a missing title and language fail', () => {
    cy.visit('cypress/fixtures/no-title.html');

    new A11yCoreBuilder().withRules(['page-title-present', 'html-lang-attr-present']).analyze().then((results) => {
      const outcome = (id) => results.checksResults.find((r) => r.ruleId === id).outcome;
      expect(outcome('page-title-present')).to.equal('fail');
      expect(outcome('html-lang-attr-present')).to.equal('fail');
    });
  });

  it('frames(true) with no sub-frames returns { topFrame, frames: [] }', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().frames(true).analyze().then((results) => {
      expect(results.topFrame.checksResults).to.be.an('array');
      expect(results.topFrame.checksResults.some((r) => r.ruleId === 'button-name-present' && r.outcome === 'fail')).to.be.true;
      expect(results.frames).to.deep.equal([]);
    });
  });

  it('frames(true) scans a same-origin sub-frame and keeps its findings separate from the top frame', () => {
    cy.visit('cypress/fixtures/frame-parent-same-origin.html');

    new A11yCoreBuilder().frames(true).analyze().then((results) => {
      const topButtonRule = results.topFrame.checksResults.find((r) => r.ruleId === 'button-name-present');
      expect(topButtonRule.outcome).to.equal('pass'); // top button has real text

      expect(results.frames).to.have.length(1);
      const frameImgRule = results.frames[0].checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(frameImgRule.outcome).to.equal('fail');
      expect(results.frames[0].title).to.equal('frame child (same-origin)');
    });
  });

  it('frames(true) recurses into a nested (grandchild) same-origin iframe, flattening every depth into one frames array', () => {
    cy.visit('cypress/fixtures/frame-nested-top.html');

    new A11yCoreBuilder().frames(true).analyze().then((results) => {
      expect(results.frames).to.have.length(2); // child + grandchild, flattened
      const childResult = results.frames.find((f) => f.title === 'nested frames -- child');
      const grandchildResult = results.frames.find((f) => f.title === 'nested frames -- grandchild');
      expect(childResult, 'child frame result should be present').to.exist;
      expect(grandchildResult, 'grandchild frame result should be present').to.exist;
      expect(childResult.checksResults.find((r) => r.ruleId === 'img-alt-present').outcome).to.equal('fail');
      expect(grandchildResult.checksResults.find((r) => r.ruleId === 'button-name-present').outcome).to.equal('fail');
    });
  });

  itWithFramePolicy('include() scopes the top frame and which of its frames are scanned when combined with frames(true) -- each scanned whole', () => {
    cy.visit('cypress/fixtures/frame-include.html');

    // 'main' matches the top frame's <main> and nothing in the child frame.
    // Passed down, it would leave the child frame unscanned; the frame
    // outside <main> is left out, as core's own scan across frames leaves it.
    new A11yCoreBuilder().include('main').frames(true).analyze().then((results) => {
      expect(results.topFrame.contextSelector).to.equal('main');
      expect(results.topFrame.contextMatch).to.deep.equal({ elementCount: 1, unmatchedSelectors: [] });

      expect(results.frames).to.have.length(1);
      expect(results.frames[0].contextSelector).to.equal(null);
      expect(results.frames[0].contextMatch).to.equal(null);
      expect(results.frames[0].checksResults.find((r) => r.ruleId === 'img-alt-present').outcome).to.equal('fail');
    });
  });

  // A frame under inert, one slotted into a component whose slot is under
  // aria-hidden, one an open modal dialog covers, and one in the dialog.
  // Needs binding-base's inheritFrameReading and a core that takes
  // engineOptions.embeddedInert.
  const itWithFrameInert = (() => {
    if (typeof require('@surea11y/binding-base').inheritFrameReading !== 'function') return it.skip;
    try {
      runa11yCoreInPage(null, null, { embeddedInert: true, strictOptions: true }, ['img-alt-present']);
      return it;
    } catch {
      return it.skip;
    }
  })();

  itWithFrameInert('frames(true) leaves out a frame behind an open modal dialog, and scans one under inert, or slotted under aria-hidden, as such', () => {
    cy.visit('cypress/fixtures/frame-inert.html');
    cy.window().should((win) => {
      expect([...win.document.querySelectorAll('iframe')].every((f) => f.contentDocument && f.contentDocument.title)).to.be.true;
    });

    // With the dialog open, only the frame in it is scanned: the browser
    // makes everything else inert.
    new A11yCoreBuilder().frames(true).analyze().then((results) => {
      expect(results.frames.map((f) => f.title || f.error)).to.deep.equal(['in-dialog']);
    });
    cy.window().then((win) => win.document.getElementById('d').close());

    // With it closed, the frame under inert, and the one slotted under
    // aria-hidden, are scanned as such, and the one it covered as it is.
    new A11yCoreBuilder().frames(true).analyze().then((results) => {
      const titles = results.frames.map((f) => f.title || f.error);
      expect([...titles].sort()).to.deep.equal(['covered', 'inert', 'slotted']);
      const img = (title) => results.frames.find((f) => f.title === title).checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(img('inert') && img('inert').outcome, 'a name is no rule of inert content').not.to.equal('fail');
      expect(img('slotted') && img('slotted').outcome, 'aria-hidden around the slot reaches the slotted frame').not.to.equal('fail');
      expect(img('covered').outcome).to.equal('fail');
    });
  });

  itWithFramePolicy('frames(true) reads frames as core does -- hidden, excluded, out-of-scope and empty ones left out, an aria-hidden one scanned as aria-hidden, one in a shadow root found', () => {
    cy.visit('cypress/fixtures/frame-policy.html');

    new A11yCoreBuilder().include('#main').exclude('.ad').frames(true).analyze().then((results) => {
      expect(results.frames.map((f) => f.title || f.error)).to.deep.equal(['aria-hidden', 'shadowed']);
      const fails = (f) => f.checksResults.filter((r) => r.outcome === 'fail').map((r) => r.ruleId);
      const [ariaHidden, shadowed] = results.frames;
      expect(fails(ariaHidden), 'out of the accessibility tree, a name is no rule').not.to.include('img-alt-present');
      expect(fails(shadowed), 'a frame in a shadow root is scanned').to.include('img-alt-present');
    });
  });

  it('frames(true) reports a genuinely cross-origin iframe as { url, error } instead of aborting the scan (honest limitation)', () => {
    cy.visit('cypress/fixtures/frame-parent-cross-origin.html');
    cy.wait(2000); // let the cross-origin iframe actually finish loading

    new A11yCoreBuilder().frames(true).analyze().then((results) => {
      expect(results.topFrame.checksResults).to.be.an('array');
      expect(results.frames).to.have.length(1);
      expect(results.frames[0].error, 'cross-origin frame should be reported as an error, not scanned').to.be.a('string');
      expect(results.frames[0].error).to.match(/[Cc]ross-origin/);
      expect(results.frames[0].url).to.equal('https://example.org/');
      expect(results.frames[0].checksResults).to.be.undefined;
    });
  });

  it('options({ customRules }) combined with frames(true) -- the custom rule runs in every reachable frame', () => {
    cy.visit('cypress/fixtures/frame-parent-same-origin.html');

    new A11yCoreBuilder().frames(true).options({ customRules: [MY_ORG_CUSTOM_RULE] }).analyze().then((results) => {
      expect(results.topFrame.checksResults.find((r) => r.ruleId === 'my-org-custom-rule').outcome).to.equal('fail');
      expect(results.frames[0].checksResults.find((r) => r.ruleId === 'my-org-custom-rule').outcome).to.equal('fail');
    });
  });

  it('withCustomRules() runs the rule in every frame when combined with frames(true)', () => {
    cy.visit('cypress/fixtures/frame-parent-same-origin.html');

    new A11yCoreBuilder().frames(true).withCustomRules(MY_ORG_CUSTOM_RULE).analyze().then((results) => {
      expect(results.topFrame.checksResults.find((r) => r.ruleId === 'my-org-custom-rule').outcome).to.equal('fail');
      expect(results.frames[0].checksResults.find((r) => r.ruleId === 'my-org-custom-rule').outcome).to.equal('fail');
    });
  });

  it('reportOnly() applies per-frame when combined with frames(true)', () => {
    cy.visit('cypress/fixtures/frame-parent-same-origin.html');

    new A11yCoreBuilder().frames(true).reportOnly(['fail']).analyze().then((results) => {
      expect(results.topFrame.checksResults.every((r) => r.outcome === 'fail')).to.be.true;
      expect(results.frames[0].checksResults.every((r) => r.outcome === 'fail')).to.be.true;
      expect(results.frames[0].checksResults.some((r) => r.ruleId === 'img-alt-present')).to.be.true;
    });
  });

  it('elementRef(true) resolves against each frame\'s own document when combined with frames(true)', () => {
    cy.visit('cypress/fixtures/frame-parent-same-origin.html');

    new A11yCoreBuilder().frames(true).elementRef(true).analyze().then((results) => {
      const rule = results.frames[0].checksResults.find((r) => r.ruleId === 'img-alt-present');
      expect(rule.outcome).to.equal('fail');
      expect(rule.occurrences[0].element.id).to.equal('inner');
    });
  });

  it('formatFailures() works end-to-end against a real scan\'s checksResults', () => {
    cy.visit('cypress/fixtures/basic.html');

    new A11yCoreBuilder().reportOnly(['fail']).analyze().then((results) => {
      const output = formatFailures(results.checksResults);
      expect(output).to.include('img-alt-present');
      expect(output).to.include('button-name-present');
      expect(output).to.include('#pic'); // surea11y prefers an ID selector when the element has one
    });
  });

  it('formatFailures() given a whole real result locates shadow-DOM findings through their host and names the core release', () => {
    cy.visit('cypress/fixtures/shadow-dom.html');

    new A11yCoreBuilder().withRules(['img-alt-present']).analyze().then((results) => {
      const output = formatFailures(results);
      expect(output).to.include('img-alt-present (serious)');
      expect(output).to.include('   at #card >>> img');
      expect(results.engine.version).to.match(/^\d+\.\d+\.\d+/);
      expect(output.endsWith(`Scanned with @surea11y/core ${results.engine.version}.`), output).to.be.true;
    });
  });

  // Readable per-violation Command Log entries (why this was added, why the
  // log names are what they are, why it isn't ported to the sibling
  // bindings).
  describe('Cypress.log() Command Log entries', () => {
    it('analyze() logs one \'surea11y error!\' entry per fail rule plus a trailing summary entry', () => {
      cy.visit('cypress/fixtures/basic.html');
      const logSpy = cy.spy(Cypress, 'log').log(false); // .log(false): don't recursively log the spy's own invocations

      // reportOnly(['fail']) scopes this down to just basic.html's
      // deterministic fails -- unscoped, this fixture (missing a <main>/<h1>
      // like every other minimal test fixture here) also carries several
      // genuine 'cantTell' manual-review findings, which _logFindings()
      // logs too (same outcomes formatFailures() covers) but aren't this
      // test's concern. withWcag('2.2', 'AA') keeps it to the WCAG target the
      // fixture is written for: a full scan also runs the AAA rules, and core
      // 1.17's target-size-enhanced fails the fixture's buttons, under 44px.
      new A11yCoreBuilder().withWcag('2.2', 'AA').reportOnly(['fail']).analyze().then((results) => {
        // basic.html's known fails: button-name-present and img-alt-present,
        // both used elsewhere in this file.
        expect(results.checksResults, 'sanity check: basic.html has known fails').to.have.length(2);

        const errorCalls = logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y error!');
        const summaryCalls = logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y violation summary');

        expect(errorCalls, 'one log entry per fail rule').to.have.length(2);
        // Each rule's severity is core's to give, and changes as core regrades its rules.
        const severityOf = (id) => results.checksResults.find((c) => c.ruleId === id).severity;
        expect(errorCalls.map((c) => c.args[0].message)).to.include.members([
          `button-name-present (${severityOf('button-name-present')}): on 1 Node`,
          `img-alt-present (${severityOf('img-alt-present')}): on 1 Node`,
        ]);

        expect(summaryCalls, 'exactly one trailing summary entry').to.have.length(1);
        expect(summaryCalls[0].args[0].message).to.equal('2 accessibility issues were detected');
      });
    });

    it('highlights an occurrence inside a shadow tree on its own element, through its shadow host', () => {
      cy.visit('cypress/fixtures/shadow-dom.html');
      const logSpy = cy.spy(Cypress, 'log').log(false);

      new A11yCoreBuilder().withRules(['img-alt-present']).analyze().then(() => {
        const [call] = logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y error!');
        expect(call.args[0].message).to.equal('img-alt-present (serious): on 1 Node');
        const $el = call.args[0].$el;
        expect($el).to.have.length(1);
        expect($el[0].getRootNode().host.id).to.equal('card');
      });
    });

    it('analyze() logs nothing when there are no fail/cantTell findings', () => {
      cy.visit('cypress/fixtures/well-formed.html');
      const logSpy = cy.spy(Cypress, 'log').log(false);

      // well-formed.html still carries a handful of genuine 'cantTell'
      // manual-review findings (contrast-computable, page-title-patterns,
      // etc.) -- reportOnly(['fail']) here isn't just trimming the payload,
      // it's what makes checksResults (and so _logFindings' own input)
      // actually empty, the same way the "no detectable violations" gate in
      // the consuming UI project's own clean-views spec only asserts on
      // 'fail', not 'cantTell'. withWcag('2.2', 'AA'), as above: under a full
      // scan, core 1.17's AAA target-size-enhanced fails its button.
      new A11yCoreBuilder().withWcag('2.2', 'AA').reportOnly(['fail']).analyze().then((results) => {
        expect(results.checksResults, 'sanity check: well-formed.html has no fails').to.have.length(0);
        expect(logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y error!')).to.have.length(0);
        expect(logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y violation summary')).to.have.length(0);
      });
    });

    it('logs a \'surea11y scan gap\' entry when include() matches no element, so the scan does not read as clean', () => {
      cy.visit('cypress/fixtures/basic.html');
      const logSpy = cy.spy(Cypress, 'log').log(false);

      new A11yCoreBuilder().include('#not-on-this-page').analyze().then((results) => {
        // Since @surea11y/core 1.10.0 nothing is scanned: every rule is
        // notApplicable, and contextMatch says why.
        expect(results.contextMatch).to.deep.equal({ elementCount: 0, unmatchedSelectors: ['#not-on-this-page'] });
        expect(results.checksResults.every((r) => r.outcome === 'notApplicable')).to.be.true;

        expect(logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y error!')).to.have.length(0);
        const gapCalls = logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y scan gap');
        expect(gapCalls).to.have.length(1);
        expect(gapCalls[0].args[0].message).to.equal('Nothing was scanned: the scan scope matched no element ("#not-on-this-page").');
        expect(gapCalls[0].args[0].consoleProps().kind).to.equal('context-not-found');
      });
    });

    it('logs a \'surea11y scan gap\' entry for part of the include() scope that matched nothing', () => {
      cy.visit('cypress/fixtures/regions-union-two.html');
      const logSpy = cy.spy(Cypress, 'log').log(false);

      new A11yCoreBuilder().include('#a').include('#missing').analyze().then((results) => {
        expect(results.contextMatch).to.deep.equal({ elementCount: 1, unmatchedSelectors: ['#missing'] });
        const gapCalls = logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y scan gap');
        expect(gapCalls.map((c) => c.args[0].message)).to.deep.equal([
          'Part of the scan scope was not scanned: no element matched "#missing".'
        ]);
      });
    });

    it('logs a \'surea11y scan gap\' entry for a custom rule the engine did not run', () => {
      cy.visit('cypress/fixtures/custom-widget-single.html');
      const logSpy = cy.spy(Cypress, 'log').log(false);

      // `deprecated: true` without `deprecation` fails core's meta
      // validation, so the rule is skipped rather than run.
      const invalidMetaRule = { ...MY_ORG_CUSTOM_RULE, meta: { ...MY_ORG_CUSTOM_RULE.meta, deprecated: true } };
      new A11yCoreBuilder().withCustomRules(invalidMetaRule).analyze().then((results) => {
        expect(results.checksResults.find((r) => r.ruleId === 'my-org-custom-rule')).to.be.undefined;
        expect(results.skippedCustomRules).to.have.length(1);
        expect(results.skippedCustomRules[0].id).to.equal('my-org-custom-rule');

        const gapCalls = logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y scan gap');
        expect(gapCalls).to.have.length(1);
        expect(gapCalls[0].args[0].message).to.match(/^Custom rule "my-org-custom-rule" did not run: /);
        expect(gapCalls[0].args[0].consoleProps().kind).to.equal('custom-rule-skipped');
      });
    });

    it('logs no \'surea11y scan gap\' entry for a scan that left nothing out', () => {
      cy.visit('cypress/fixtures/basic.html');
      const logSpy = cy.spy(Cypress, 'log').log(false);

      new A11yCoreBuilder().include('img').analyze().then(() => {
        expect(logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y scan gap')).to.have.length(0);
      });
    });

    it('frames(true) logs each same-origin sub-frame\'s findings separately from the top frame\'s', () => {
      cy.visit('cypress/fixtures/frame-parent-same-origin.html');
      const logSpy = cy.spy(Cypress, 'log').log(false);

      new A11yCoreBuilder().frames(true).analyze().then(() => {
        const errorCalls = logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y error!');
        // Top frame's own button has real text (passes); only the child
        // frame's img-alt-present should have logged.
        expect(errorCalls.some((c) => c.args[0].message.startsWith('img-alt-present'))).to.be.true;
        expect(errorCalls.some((c) => c.args[0].message.startsWith('button-name-present'))).to.be.false;
      });
    });
  });

  // A pack, named by its module (cypress/fixtures/acme-pack.js): the plugin
  // prepares it in Node. A rule, a 7:1 variant of contrast-minimum, and a
  // checklist profile with one item.
  const ACME_PACK = './cypress/fixtures/acme-pack.js';

  it('withPacks() runs a pack in the AUT, its profile and variant included', () => {
    cy.visit('cypress/fixtures/pack.html');
    new A11yCoreBuilder().withPacks(ACME_PACK).options({ profile: 'acme-1' }).analyze().then((result) => {
      expect(result.engine.packs).to.deep.equal(['@acme/a11y-rules@1.0.0']);
      expect(result.engine.profile).to.equal('acme-1');
      const outcome = (id) => result.checksResults.find((r) => r.ruleId === id).outcome;
      expect(outcome('acme-no-widget')).to.equal('fail');
      // #767676 on white is 4.54:1: core's rule passes, the 7:1 variant fails.
      expect(outcome('contrast-minimum')).to.equal('pass');
      expect(outcome('acme-contrast-enhanced')).to.equal('fail');
      expect(result.rulesResults.find((r) => r.ruleId === 'acme-text').outcome).to.equal('fail');
    });
  });

  it('withPacks() runs the pack in a same-origin sub-frame too, with frames(true)', () => {
    cy.visit('cypress/fixtures/frame-parent-same-origin.html');
    new A11yCoreBuilder().frames(true).withPacks(ACME_PACK).analyze().then((results) => {
      for (const r of [results.topFrame, results.frames[0]]) {
        expect(r.engine.packs).to.deep.equal(['@acme/a11y-rules@1.0.0']);
        expect(r.checksResults.find((c) => c.ruleId === 'acme-no-widget').outcome).to.equal('fail');
      }
    });
  });

  it('withPacks() can scan the same page twice', () => {
    cy.visit('cypress/fixtures/pack.html');
    for (let i = 0; i < 2; i++) {
      new A11yCoreBuilder().withPacks(ACME_PACK).withRules('acme-no-widget').analyze().then((result) => {
        expect(result.checksResults.map((r) => [r.ruleId, r.outcome])).to.deep.equal([['acme-no-widget', 'fail']]);
      });
    }
  });

  it('withPacks() takes a module name, not a pack object', () => {
    for (const call of [() => new A11yCoreBuilder().withPacks({ name: '@acme/a11y-rules', version: '1.0.0' }), () => new A11yCoreBuilder().withPacks('  ')]) {
      let err = null;
      try { call(); } catch (e) { err = e; }
      expect(err, 'expected the call to throw').to.be.instanceOf(Error);
      expect(err.message).to.include('name each pack by its module');
    }
  });

  it('withPacks() fails the test before scanning for a pack whose core range leaves out the installed core', (done) => {
    cy.visit('cypress/fixtures/pack.html');
    const logSpy = cy.spy(Cypress, 'log').log(false);
    cy.on('fail', (err) => {
      expect(err.message).to.include('@acme/a11y-rules-next: it supports core ^2.0.0');
      expect(logSpy.getCalls().filter((c) => /^surea11y /.test(c.args[0].name))).to.have.length(0);
      done();
      return false;
    });
    new A11yCoreBuilder().withPacks('./cypress/fixtures/acme-pack-core-2.js').analyze();
  });

  it('logs a \'surea11y scan gap\' entry for a pack the page does not run', () => {
    cy.visit('cypress/fixtures/basic.html');
    const logSpy = cy.spy(Cypress, 'log').log(false);
    new A11yCoreBuilder().options({ packs: ['@acme/not-registered@1.0.0'] }).withRules('img-alt-present').analyze().then((result) => {
      expect(getScanGaps(result).map((g) => [g.kind, g.pack.name])).to.deep.equal([['pack-skipped', '@acme/not-registered@1.0.0']]);
      const gapCalls = logSpy.getCalls().filter((c) => c.args[0].name === 'surea11y scan gap');
      expect(gapCalls.map((c) => c.args[0].consoleProps().kind)).to.deep.equal(['pack-skipped']);
      expect(gapCalls[0].args[0].message).to.match(/^Pack "@acme\/not-registered@1\.0\.0" did not run: /);
    });
  });

  it('withWcag() runs a WCAG target, and withBestPractices() adds the best practices', () => {
    cy.visit('cypress/fixtures/basic.html');
    new A11yCoreBuilder().withWcag('2.2', 'AA').analyze().then((target) => {
      const ids = target.checksResults.map((r) => r.ruleId);
      expect(target.engine.wcagVersion).to.equal('2.2');
      expect(ids).to.include('img-alt-present');
      expect(ids, '4.1.1 is no part of a WCAG 2.2 target').not.to.include('duplicate-id');
      expect(ids).not.to.include('region');
    });
    new A11yCoreBuilder().withWcag('2.2', 'AA').withBestPractices().analyze().then((withBest) => {
      expect(withBest.checksResults.map((r) => r.ruleId)).to.include('region');
    });
  });

  it('withWcag() throws at the call, with code INVALID_RUN_ONLY, for a version or level it does not know', () => {
    for (const call of [() => new A11yCoreBuilder().withWcag('3.0'), () => new A11yCoreBuilder().withWcag('2.2', 'AAAA')]) {
      let err = null;
      try { call(); } catch (e) { err = e; }
      expect(err, 'expected the call to throw').to.be.instanceOf(TypeError);
      expect(err.code).to.equal('INVALID_RUN_ONLY');
    }
  });

  it('strictOptions fails the scan on a misspelt option with code INVALID_ENGINE_OPTIONS', (done) => {
    cy.visit('cypress/fixtures/basic.html');
    cy.on('fail', (err) => {
      expect(err.code).to.equal('INVALID_ENGINE_OPTIONS');
      expect(err.message).to.include('lcoale');
      done();
      return false;
    });
    new A11yCoreBuilder().options({ strictOptions: true, lcoale: 'fr' }).analyze();
  });

  it('a frames(true) result goes to @surea11y/core\'s SARIF report with every frame\'s findings', () => {
    cy.visit('cypress/fixtures/frame-parent-img.html');
    new A11yCoreBuilder().frames(true).withRules('img-alt-present').analyze().then((results) => cy.task('renderSarif', results)).then((sarif) => {
      const run = JSON.parse(sarif).runs[0];
      const failures = run.results.filter((r) => r.ruleId === 'img-alt-present' && r.level === 'error');
      expect(failures, JSON.stringify(failures.map((r) => r.locations))).to.have.length(2);
      const notices = (run.invocations || []).flatMap((i) => i.toolExecutionNotifications || []);
      expect(notices.map((n) => n.message.text), 'no frame reported as not scanned').to.deep.equal([]);
    });
  });
});

describe('@surea11y/core 1.12', () => {
  const FIXTURE = 'cypress/fixtures/internals-components.html';
  const outcomeOf = (result, ruleId) => {
    const check = result.checksResults.find((r) => r.ruleId === ruleId);
    return check ? check.outcome : undefined;
  };

  it('wcagLevel() reaches the engine: a contrast check at AA reports 1.4.3 and no 1.4.6', () => {
    cy.visit('cypress/fixtures/well-formed.html');
    new A11yCoreBuilder().withRules('contrast-computable').wcagLevel('aa').analyze().then((results) => {
      expect(results.engine.wcagLevel).to.equal('AA');
      expect(results.rulesResults.map((r) => r.ruleId)).to.deep.equal(['wcag-1.4.3-contrast-minimum']);
      expect(results.checksResults.map((r) => r.ruleId)).to.deep.equal(['contrast-computable']);
    });
  });

  it('a scan under forced colors emulated through the DevTools protocol records engine.environment.forcedColors', () => {
    // Cypress.automation() runs when called, so it goes in a .then() to run
    // in its place in the command queue.
    const emulate = (value) => cy.then(() => Cypress.automation('remote:debugger:protocol', {
      command: 'Emulation.setEmulatedMedia',
      params: { features: [{ name: 'forced-colors', value }] }
    }));
    emulate('active');
    cy.visit('cypress/fixtures/well-formed.html');
    new A11yCoreBuilder().withRules('contrast-minimum').analyze().then((results) => {
      expect(results.engine.environment.forcedColors).to.equal('active');
    });
    emulate('');
    new A11yCoreBuilder().withRules('contrast-minimum').analyze().then((results) => {
      expect(results.engine.environment.forcedColors).to.equal('none');
    });
  });

  it('without the internals hook, a component named through private internals is a question, a role set only there is not seen, and the Command Log says how to read them', () => {
    cy.spy(Cypress, 'log').log(false).as('log');
    cy.visit(FIXTURE);
    new A11yCoreBuilder().include('#check').withRules('binary-control-name-present').analyze().then((results) => {
      expect(results.engine.environment.internalsHook).to.equal(undefined);
      expect(outcomeOf(results, 'binary-control-name-present')).to.equal('cantTell');
    });
    cy.get('@log').should((log) => {
      const notes = log.getCalls().filter((c) => c.args[0] && c.args[0].name === 'surea11y scan note');
      expect(notes).to.have.length(1);
      expect(notes[0].args[0].message).to.match(/1 custom element was asked about .*installInternalsHook\(\)/);
    });
    new A11yCoreBuilder().include('#toggle').withRules('binary-control-name-present').analyze().then((results) => {
      expect(outcomeOf(results, 'binary-control-name-present')).to.equal('notApplicable');
    });
  });

  it('installInternalsHook as onBeforeLoad reads them: the named component passes, and the unnamed switch is checked and fails', () => {
    cy.visit(FIXTURE, { onBeforeLoad: installInternalsHook });
    new A11yCoreBuilder().include('#check').analyze().then((results) => {
      expect(results.engine.environment.internalsHook).to.equal('early');
      expect(outcomeOf(results, 'binary-control-name-present')).to.equal('pass');
      expect(outcomeOf(results, 'aria-required-attr')).to.equal('pass');
    });
    new A11yCoreBuilder().include('#toggle').withRules('binary-control-name-present').analyze().then((results) => {
      expect(outcomeOf(results, 'binary-control-name-present')).to.equal('fail');
    });
    new A11yCoreBuilder().include('#named-toggle').withRules('binary-control-name-present').analyze().then((results) => {
      expect(outcomeOf(results, 'binary-control-name-present')).to.equal('pass');
    });
  });

  it('installInternalsHook() throws a TypeError for anything but a window', () => {
    for (const bad of [null, {}, 'window']) {
      // Checked by name: Chai's TypeError is another window's.
      let thrown;
      try { installInternalsHook(bad); } catch (e) { thrown = e; }
      expect(thrown && thrown.name).to.equal('TypeError');
      expect(thrown.message).to.match(/^installInternalsHook\(\): expected the app's window/);
    }
    expect(A11yCoreBuilder.installInternalsHook).to.be.a('function');
  });

  it('plannedChecks() and plannedCriteria() list, through the plugin, what analyze() then reports', () => {
    cy.visit('cypress/fixtures/basic.html');
    const builder = new A11yCoreBuilder().withWcag('2.2', 'AA');
    const ids = (list, key) => list.map((e) => e[key]).sort();
    builder.analyze().then((results) => {
      builder.plannedChecks().then((checks) => {
        expect(ids(checks, 'ruleId')).to.deep.equal(ids(results.checksResults, 'ruleId'));
      });
      builder.plannedCriteria().then((criteria) => {
        expect(ids(criteria, 'id')).to.deep.equal(ids(results.rulesResults, 'ruleId'));
      });
    });
  });

  it('plannedChecks() sends a live custom rule and a pack to Node', () => {
    const builder = new A11yCoreBuilder()
      .withPacks('./cypress/fixtures/acme-pack.js')
      .withCustomRules({ ...MY_ORG_CUSTOM_RULE, meta: { ...MY_ORG_CUSTOM_RULE.meta, tags: ['custom', 'wcag2a', 'wcag111'] } })
      .withRules(['my-org-custom-rule', 'img-alt-present']);
    builder.plannedChecks().then((checks) => {
      expect(checks.map((c) => c.ruleId).sort()).to.deep.equal(['img-alt-present', 'my-org-custom-rule']);
    });
  });
});

describe('@surea11y/core 1.14: steps for questions, the listener and live-region hooks', () => {
  const outcomeOf = (result, ruleId) => {
    const check = result.checksResults.find((r) => r.ruleId === ruleId);
    return check ? check.outcome : undefined;
  };
  const QUESTION = 'cypress/fixtures/question.html';
  const SCRIPTED_BUTTON = 'cypress/fixtures/scripted-button.html';
  const LIVE_REGION = 'cypress/fixtures/live-region.html';

  it('a question says how to answer it, through the plugin, and formatFailures() lists it after the failures', () => {
    cy.visit(QUESTION);
    new A11yCoreBuilder().withRules(['heading-order', 'img-alt-present']).elementRef(true).analyze().then((results) => {
      const [question] = results.checksResults.find((r) => r.ruleId === 'heading-order').occurrences;
      expect(question.lean.toward).to.equal('fail');
      expect(question.howToCheck.steps, 'the steps the in-page engine leaves out are added').not.to.be.empty;
      expect(question.howToCheck.passWhen).to.be.a('string');
      // The occurrence keeps its live element: only a copy went to Node.
      expect(question.element.tagName).to.equal('H3');
      const text = formatFailures(results, { howToCheck: true });
      expect(text).to.match(/^1\) img-alt-present \(serious\): /);
      expect(text).to.match(/\n2\) heading-order \(\w+, likely fails\): /);
      expect(text).to.match(/\n {3}How to check:\n {5}1\. /);
      // core's leaningFailures() reads the result in the spec too.
      expect(leaningFailures(results).map((f) => f.ruleId)).to.deep.equal(['heading-order']);
      expect(leaningFailures(results, { wcagOnly: true })).to.deep.equal([]);
    });
  });

  it('with frames(true) and reportOnly(), each frame\'s questions get their steps', () => {
    cy.visit('cypress/fixtures/frame-parent-same-origin.html');
    new A11yCoreBuilder().frames(true).reportOnly(['fail', 'cantTell']).analyze().then((results) => {
      expect(results.frames).to.have.length(1);
      for (const frame of [results.topFrame, results.frames[0]]) {
        const questions = frame.checksResults.flatMap((c) => c.occurrences.filter((o) => occurrenceOutcome(c, o) === 'cantTell'));
        const answered = questions.filter((o) => o.howToCheck);
        expect(answered, `${frame.url}: questions with their steps`).not.to.be.empty;
        for (const occ of answered) expect(occ.howToCheck.steps).not.to.be.empty;
      }
    });
  });

  it('without the plugin\'s config, analyze() gives the result without steps and no error', () => {
    const name = typeof Cypress.expose === 'function' ? 'expose' : 'env';
    cy.stub(Cypress, name).callThrough().withArgs('surea11yPlugin').returns(undefined);
    cy.spy(Cypress, 'log').log(false).as('log');
    cy.visit(QUESTION);
    new A11yCoreBuilder().withRules('heading-order').analyze().then((results) => {
      const [question] = results.checksResults[0].occurrences;
      expect(question.lean.toward).to.equal('fail');
      expect(question.howToCheck).to.equal(undefined);
    });
  });

  it('without the listener hook, a button given its click listener from script is not judged, and the Command Log says how to have it judged', () => {
    cy.spy(Cypress, 'log').log(false).as('log');
    cy.visit(SCRIPTED_BUTTON);
    new A11yCoreBuilder().include('#scripted').withRules('click-handler-keyboard-operable').analyze().then((results) => {
      expect(results.engine.environment.listenerHook).to.equal(undefined);
      expect(outcomeOf(results, 'click-handler-keyboard-operable')).not.to.equal('fail');
    });
    new A11yCoreBuilder().include('#inline').withRules('click-handler-keyboard-operable').analyze().then((results) => {
      expect(outcomeOf(results, 'click-handler-keyboard-operable')).to.equal('cantTell');
      expect(getScanNotes(results).map((n) => n.kind)).to.include('listener-hook');
    });
    cy.get('@log').should((log) => {
      const notes = log.getCalls().filter((c) => c.args[0] && c.args[0].name === 'surea11y scan note');
      expect(notes).to.have.length(1);
      expect(notes[0].args[0].consoleProps().kind).to.equal('listener-hook');
      expect(notes[0].args[0].message).to.match(/^1 finding \(click-handler-keyboard-operable\) was judged .*installListenerHook\(\)/);
    });
  });

  it('installListenerHook as onBeforeLoad: the button given its click listener from script fails', () => {
    cy.visit(SCRIPTED_BUTTON, { onBeforeLoad: installListenerHook });
    new A11yCoreBuilder().include('#scripted').withRules('click-handler-keyboard-operable').analyze().then((results) => {
      expect(results.engine.environment.listenerHook).to.equal('early');
      expect(outcomeOf(results, 'click-handler-keyboard-operable')).to.equal('fail');
      expect(results.checksResults[0].occurrences[0].data.details.reasonCode).to.equal('CLICK_HANDLER_NO_KEY_LISTENER');
    });
  });

  it('A11yCoreBuilder.announcements() is null without the live-region hook', () => {
    cy.visit(LIVE_REGION);
    A11yCoreBuilder.announcements().then((said) => {
      expect(said).to.equal(null);
    });
  });

  it('installLiveRegionHook as onBeforeLoad: announcements() returns what the region was given, with its selector', () => {
    cy.visit(LIVE_REGION, { onBeforeLoad: installLiveRegionHook });
    cy.get('#save').click();
    A11yCoreBuilder.announcements().then((said) => {
      expect(said.map((a) => [a.text, a.politeness, a.selector, a.behindModal])).to.deep.equal([['Saved', 'polite', '#status', false]]);
    });
    A11yCoreBuilder.announcements({ includeBehindModal: true }).then((said) => {
      expect(said.map((a) => a.text)).to.deep.equal(['Saved']);
    });
    new A11yCoreBuilder().withRules('img-alt-present').analyze().then((results) => {
      expect(results.engine.environment.liveRegionHook).to.equal('early');
    });
  });

  it('announcements() fails the test for an option it does not know', (done) => {
    cy.visit(LIVE_REGION, { onBeforeLoad: installLiveRegionHook });
    cy.on('fail', (err) => {
      expect(err.message).to.include('no option named "selectors"');
      done();
      return false;
    });
    A11yCoreBuilder.announcements({ selectors: false });
  });

  it('the hook installers throw a TypeError for anything but a window, and are on the builder too', () => {
    for (const [name, install] of [['installListenerHook', installListenerHook], ['installLiveRegionHook', installLiveRegionHook]]) {
      for (const bad of [null, {}, 'window']) {
        let thrown;
        try { install(bad); } catch (e) { thrown = e; }
        expect(thrown && thrown.name).to.equal('TypeError');
        expect(thrown.message).to.match(new RegExp(`^${name}\\(\\): expected the app's window`));
      }
      expect(A11yCoreBuilder[name]).to.be.a('function');
    }
  });

  it('getScanNotes() and formatFailures() have the listener note in a spec, from core\'s HOOK_REASON_CODES in the bundle', () => {
    // A result as a scan without the listener hook writes one: a question
    // the hook would have decided.
    const result = {
      checksResults: [{
        ruleId: 'click-handler-keyboard-operable',
        outcome: 'cantTell',
        occurrences: [{ selector: 'div', data: { details: { reasonCode: 'CLICK_HANDLER_NO_KEY_HANDLER' } } }]
      }],
      engine: { environment: {} }
    };
    const notes = getScanNotes(result).filter((n) => n.kind === 'listener-hook');
    expect(notes.map((n) => [n.hook, n.findingCount, n.rules])).to.deep.equal([['none', 1, ['click-handler-keyboard-operable']]]);
    expect(getScanNotes(result, { hookReasonCodes: {} }).filter((n) => n.kind === 'listener-hook')).to.have.length(0);
    // formatFailures() prints it too, from the same codes.
    expect(formatFailures(result)).to.match(/was judged without seeing the listeners .*installListenerHook\(\)/);
    expect(formatFailures(result, { hookReasonCodes: {} })).not.to.include('installListenerHook');
  });

  describe('failGate()', () => {
    const fails = (results) => results.checksResults.filter((r) => r.outcome === 'fail').map((r) => [r.ruleId, r.occurrences.length]).sort();

    it('gives the same fails as a full scan, with fewer rules run, the list worked out by the plugin', () => {
      cy.task('surea11y:failGate', { engineOptions: {}, packs: [] }).then((list) => {
        if (!list) return; // core before 1.19: nothing to compare
        cy.visit('cypress/fixtures/basic.html');
        let full;
        new A11yCoreBuilder().analyze().then((results) => { full = results; });
        new A11yCoreBuilder().failGate().analyze().then((gated) => {
          expect(fails(gated)).to.deep.equal(fails(full));
          expect(fails(full)).to.have.length.greaterThan(0);
          expect(gated.checksResults.length).to.be.lessThan(full.checksResults.length);
        });
      });
    });

    it('plannedChecks() lists what a failGate() scan runs', () => {
      cy.task('surea11y:failGate', { engineOptions: {}, packs: [] }).then((list) => {
        if (!list) return;
        let all;
        new A11yCoreBuilder().plannedChecks().then((checks) => { all = checks.map((c) => c.ruleId); });
        new A11yCoreBuilder().failGate().plannedChecks().then((checks) => {
          const gated = checks.map((c) => c.ruleId);
          expect(gated.length).to.be.lessThan(all.length);
          expect(gated.some((id) => list.includes(id))).to.equal(false);
        });
      });
    });
  });
});
