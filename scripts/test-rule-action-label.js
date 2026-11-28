#!/usr/bin/env node
// Regression tests for module-backed action labels in the K.R.O.T. rules table.
//
// Bug being guarded: a rule with action=xray showed the raw action id `xray`
// on the first paint and only switched to the Hub label `Xray — Xray JSON`
// after the catalog arrived (~3s). The first paint must already show the real
// label.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const sourcePath = process.env.KROT_SECTION_JS
  ? path.resolve(process.env.KROT_SECTION_JS)
  : path.join(
      root,
      "luci-app-krot/htdocs/luci-static/resources/view/podkop/section.js",
    );
const source = fs.readFileSync(sourcePath, "utf8");

function extractFunction(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`Function ${name} not found`);
  // Walk braces so nested blocks (if/for/try) do not cut the function short.
  let depth = 0;
  let i = source.indexOf("{", start);
  const bodyStart = i;
  for (; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) break;
    }
  }
  return source.slice(start, i + 1);
}

{
  // The label resolver must consult the Hub catalog before falling back.
  const fn = extractFunction("getActionOptionLabel");
  assert.match(fn, /getModuleActionById/);
  assert.match(fn, /return moduleAction\.label/);
  console.log("PASS: getActionOptionLabel prefers the Hub module label");
}

function buildHarness({ moduleActions }) {
  const functions = [
    extractFunction("getRuleConfiguredAction"),
    extractFunction("getRuleResolvedAction"),
    extractFunction("getActionOptionLabel"),
    extractFunction("getRuleActionDisplayValue"),
  ].join("\n\n");

  const sandbox = {
    getModuleActions: () => moduleActions,
    getModuleActionById: (action) =>
      moduleActions.find((entry) => entry.id === `${action || ""}`) || null,
    uci: {
      get: (pkg, sectionId, option) =>
        option === "action" ? sectionId : undefined,
    },
    UCI_PACKAGE: "krot",
    _: (value) => value,
  };

  const factory = new Function(
    "sandbox",
    `const { uci, UCI_PACKAGE, _, getModuleActionById, getModuleActions } = sandbox;
     ${functions}
     return { getActionOptionLabel, getRuleActionDisplayValue };`,
  );

  return factory(sandbox);
}

const XRAY_MODULE_ACTIONS = [
  { id: "xray", label: "Xray — Xray JSON", moduleId: "xray" },
];

{
  const { getRuleActionDisplayValue } = buildHarness({
    moduleActions: XRAY_MODULE_ACTIONS,
  });
  assert.equal(
    getRuleActionDisplayValue("xray"),
    "Xray — Xray JSON",
    "a module action must render its Hub label",
  );
  console.log("PASS: action=xray renders as 'Xray — Xray JSON'");
}

{
  // Without the catalog the label degrades to the raw id; this is exactly the
  // flicker that the first-paint wait below prevents.
  const { getRuleActionDisplayValue } = buildHarness({ moduleActions: [] });
  assert.equal(getRuleActionDisplayValue("xray"), "xray");
  console.log("PASS: without the catalog the label degrades to the raw id");
}

{
  const { getRuleActionDisplayValue } = buildHarness({
    moduleActions: XRAY_MODULE_ACTIONS,
  });
  assert.equal(getRuleActionDisplayValue("vpn"), "Interfaces");
  assert.equal(getRuleActionDisplayValue("zapret"), "Zapret2");
  assert.equal(getRuleActionDisplayValue("byedpi"), "ByeDPI");
  assert.equal(getRuleActionDisplayValue("direct"), "Direct");
  console.log("PASS: built-in actions keep their own labels");
}

{
  // The action cell must wait for the catalog before the first paint.
  const anchor = source.indexOf('"_action_display",');
  assert.ok(anchor > 0, "action display option not found");
  const loadBlock = source.slice(anchor, anchor + 1200);
  assert.match(
    loadBlock,
    /ensureModuleActionsLoadedWithin\(MODULE_ACTIONS_PAINT_TIMEOUT\)/,
    "the action cell must wait for the module catalog before painting",
  );
  assert.match(loadBlock, /ensureActionProvidersAvailabilityLoaded\(\)/);
  console.log("PASS: the action cell waits for the catalog before painting");
}

{
  // The old fixed-delay refresh is gone; the correction now runs when the
  // catalog resolves.
  const warmStart = source.indexOf("ensureModuleConfigOptions(section);");
  const warmBlock = source.slice(warmStart, warmStart + 700);
  assert.doesNotMatch(
    warmBlock,
    /setTimeout\(\s*\(\)\s*=>\s*\{[\s\S]*?\},\s*3000\s*\)/,
    "the fixed 3000ms label refresh must be removed",
  );
  assert.match(warmBlock, /refreshRuleActionBadges\(\)/);
  console.log("PASS: label correction is driven by the catalog, not a 3s delay");
}

{
  // The bounded wait must resolve immediately when the catalog is already
  // loaded, when it resolves in time, and when it never arrives (cap).
  const fn = extractFunction("ensureModuleActionsLoadedWithin");
  assert.match(fn, /window\.setTimeout\(finish, timeout\)/);

  const state = { moduleActionsLoaded: false, moduleActions: [] };
  const factory = new Function(
    "state",
    "ensureModuleActionsLoaded",
    "window",
    `let actionProvidersAvailabilityState = state;
     function getModuleActions() { return state.moduleActions; }
     const MODULE_ACTIONS_PAINT_TIMEOUT = 1500;
     ${fn}
     return { ensureModuleActionsLoadedWithin };`,
  );

  const immediate = factory(
    { moduleActionsLoaded: true, moduleActions: XRAY_MODULE_ACTIONS },
    () => Promise.resolve(XRAY_MODULE_ACTIONS),
    { setTimeout, clearTimeout },
  );
  const timer = { fired: false };
  const capped = factory(
    state,
    () => new Promise(() => {}), // never resolves, like a stalled hub fetch
    {
      setTimeout: (callback, delay) => {
        timer.fired = delay === 1500;
        callback();
        return 1;
      },
      clearTimeout: () => {},
    },
  );

  Promise.all([
    immediate.ensureModuleActionsLoadedWithin(1500),
    capped.ensureModuleActionsLoadedWithin(1500),
  ]).then(([loaded, cappedResult]) => {
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, "xray");
    assert.deepEqual(cappedResult, []);
    assert.equal(timer.fired, true);
    console.log("PASS: the catalog wait is capped and never rejects");
    console.log("All module action label tests passed.");
  });
}
