#!/usr/bin/env node
// Regression tests for source-scope badges in the K.R.O.T. rules table.
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const sourcePath = process.env.KROT_PODKOP_JS
  ? path.resolve(process.env.KROT_PODKOP_JS)
  : path.join(root, "luci-app-krot/htdocs/luci-static/resources/view/podkop/podkop.js");
const source = fs.readFileSync(sourcePath, "utf8");
const match = source.match(
  /function normalizeRuleSourceValues[\s\S]*?(?=function addNameColumnWithDrag)/,
);
if (!match) throw new Error("Rule source badge functions not found");

class MockElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.style = {};
    this.className = "";
    this.textContent = "";
    this.title = "";
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }
}

function load(configuredValue) {
  const calls = [];
  const document = {
    createElement: (tagName) => new MockElement(tagName),
  };
  const uci = {
    get: (...args) => {
      calls.push(args);
      return configuredValue;
    },
  };
  const factory = new Function(
    "document",
    "uci",
    "UCI_PACKAGE",
    "_",
    `${match[0]}; return { getRuleSourceValues, createRuleSourceBadge };`,
  );
  return {
    ...factory(document, uci, "krot", (value) => value),
    calls,
  };
}

{
  const { calls, createRuleSourceBadge } = load("192.168.1.0/24");
  const badge = createRuleSourceBadge("main");
  // The chip stays tiny: short label only, the subnet is in the tooltip, so the
  // name column keeps its width.
  assert.equal(badge.textContent, "Source");
  assert.equal(badge.title, "Source IPs: 192.168.1.0/24");
  assert.equal(badge.className, "ifacebadge krot-rule-source-badge");
  assert.match(badge.style.cssText, /font-size:\.7em/);
  assert.match(badge.style.cssText, /opacity:\.7/);
  assert.deepEqual(calls, [["krot", "main", "source_ip_cidr"]]);
  console.log("PASS: the live main rule gets a compact Source chip");
}

{
  // The chip must not grow with the number of configured values.
  const single = load("192.168.1.0/24").createRuleSourceBadge("main");
  const many = load(["192.168.1.0/24", "192.168.2.10", "10.0.0.0/8"]).createRuleSourceBadge(
    "main",
  );
  assert.equal(single.textContent, many.textContent);
  assert.equal(many.textContent, "Source");
  assert.equal(many.title, "Source IPs: 192.168.1.0/24, 192.168.2.10, 10.0.0.0/8");
  console.log("PASS: several source values keep the same tiny chip and a full tooltip");
}

for (const emptyValue of [undefined, null, "", [], ["", "  "]]) {
  const { calls, createRuleSourceBadge } = load(emptyValue);
  assert.equal(createRuleSourceBadge("empty"), null);
  assert.deepEqual(calls, [["krot", "empty", "source_ip_cidr"]]);
}
console.log("PASS: rules without Source IPs get no chip at all");

{
  const unsafeValue = '<img src=x onerror="alert(1)">';
  const { createRuleSourceBadge } = load(unsafeValue);
  const badge = createRuleSourceBadge("main");
  assert.equal(badge.textContent, "Source");
  assert.equal(badge.title, `Source IPs: ${unsafeValue}`);
  assert.equal(Object.hasOwn(badge, "innerHTML"), false);
  console.log("PASS: configured values stay in a text tooltip, never HTML");
}

// Wiring: the chip belongs to the name cell, the action cell keeps its own badge.
const nameCellStart = source.indexOf("const nameSpan = document.createElement('span')");
const nameCellEnd = source.indexOf("trEl.insertBefore(nameTd, trEl.firstChild)");
if (nameCellStart < 0 || nameCellEnd < nameCellStart) {
  throw new Error("Name cell renderer not found");
}
const nameCell = source.slice(nameCellStart, nameCellEnd);
if (!nameCell.includes("const sourceBadge = createRuleSourceBadge(sectionId)")) {
  throw new Error("The Source chip is not attached to the rule name cell");
}
if (!nameCell.includes("nameTd.appendChild(sourceBadge)")) {
  throw new Error("The Source chip is not appended to the name cell");
}
console.log("PASS: the Source chip is rendered in the rule name cell");

const actionCellStart = source.indexOf('const actionTd = trEl.querySelector');
const actionCellEnd = source.indexOf("// Moves the GridSection \"Add\" row");
if (actionCellStart < 0 || actionCellEnd < actionCellStart) {
  throw new Error("Action cell renderer not found");
}
const actionCell = source.slice(actionCellStart, actionCellEnd);
if (actionCell.includes("createRuleSourceBadge")) {
  throw new Error("The action cell must not carry the Source chip");
}
if (!actionCell.includes("badge.className = 'ifacebadge'")) {
  throw new Error("The action cell lost its action badge");
}
console.log("PASS: the action cell keeps only the action badge");

console.log("All rule source badge tests passed.");
