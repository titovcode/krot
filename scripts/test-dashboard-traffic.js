#!/usr/bin/env node
// Regression tests for per-rule live traffic rates on the dashboard.
"use strict";

const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const sourcePath = process.env.KROT_MAIN_JS
  ? path.resolve(process.env.KROT_MAIN_JS)
  : path.join(root, "luci-app-krot/htdocs/luci-static/resources/view/podkop/main.js");
const source = fs.readFileSync(sourcePath, "utf8");
const match = source.match(/function Na\(e\)\{.*?\}(?=async function vi)/s);
if (!match) throw new Error("Dashboard section traffic functions not found");

let now = 0;

function load(sections) {
  now = 1000000;
  const section = {
    code: "tunel-out",
    sectionName: "tunel",
    displayName: "tunel",
    action: "xray",
  };
  let state = { sectionsWidget: { data: sections || [section] } };
  const store = {
    get: () => state,
    set: (patch) => {
      state = { ...state, ...patch };
    },
  };
  const cache = {};
  const factory = new Function(
    "d",
    "Wt",
    "X",
    "Date",
    "sectionTrafficHistory",
    "sectionTrafficSampleTime",
    `${match[0]}; return { Da, Na };`,
  );
  const { Da, Na } = factory(
    store,
    cache,
    (value) => value,
    { now: () => now },
    new Map(),
    0,
  );
  return {
    Da,
    Na,
    cache,
    state: () => state,
    advance: (milliseconds) => {
      now += milliseconds;
    },
  };
}

function connection(id, upload, download, chain = "tunel-out") {
  return { id, chains: [chain], rule: "", upload, download };
}

function assertTraffic(actual, upload, download, message) {
  if (actual.upload !== upload || actual.download !== download) {
    throw new Error(`${message}: expected ${upload}/${download} B/s, got ${JSON.stringify(actual)}`);
  }
}

{
  const { Da, Na, state, cache, advance } = load();
  Da({ connections: [connection("idle", 2740000, 180000000)] });
  assertTraffic(state().sectionsWidget.data[0].traffic, 0, 0, "the first snapshot is only a baseline");

  advance(1000);
  Da({ connections: [connection("idle", 2742000, 180010000)] });
  assertTraffic(state().sectionsWidget.data[0].traffic, 2000, 10000, "one-second counter delta");

  advance(1000);
  Da({ connections: [connection("idle", 2742000, 180010000)] });
  assertTraffic(state().sectionsWidget.data[0].traffic, 0, 0, "an idle connection with 180 MB of history");
  assertTraffic(cache.tunel, 0, 0, "idle traffic cache");
  assertTraffic(Na([{ sectionName: "tunel" }])[0].traffic, 0, 0, "section refresh after idle traffic");
  console.log("PASS: old cumulative bytes never appear as current speed, including idle connections");
}

{
  const { Da, state, advance } = load();
  Da({ connections: [connection("old", 100, 1000)] });
  advance(1000);
  Da({
    connections: [
      connection("old", 100, 1000),
      connection("new", 9000000, 500000000),
    ],
  });
  assertTraffic(state().sectionsWidget.data[0].traffic, 0, 0, "a new connection must not dump its history into the rate");

  advance(1000);
  Da({
    connections: [
      connection("old", 110, 1100),
      connection("new", 9000020, 500000200),
    ],
  });
  assertTraffic(state().sectionsWidget.data[0].traffic, 30, 300, "both established connections after their baselines");
  console.log("PASS: new connections establish a baseline before contributing traffic rates");
}

{
  const { Da, state, advance } = load();
  Da({
    connections: [
      connection("large", 8000000, 900000000),
      connection("remaining", 100, 1000),
    ],
  });
  advance(1000);
  Da({ connections: [connection("remaining", 150, 1500)] });
  assertTraffic(state().sectionsWidget.data[0].traffic, 50, 500, "a closed large connection must not hide the remaining rate");
  console.log("PASS: closing one connection does not distort the rates of the others");
}

{
  const { Da, state, advance } = load();
  Da({ connections: [connection("stale", 100, 1000)] });
  advance(10000);
  Da({ connections: [connection("stale", 1000000, 10000000)] });
  assertTraffic(state().sectionsWidget.data[0].traffic, 0, 0, "a stale sampling gap establishes a fresh baseline");

  advance(1000);
  Da({ connections: [connection("stale", 1000025, 10000250)] });
  assertTraffic(state().sectionsWidget.data[0].traffic, 25, 250, "the first fresh sample after a stale gap");
  console.log("PASS: stale samples and reconnects do not produce artificial speed spikes");
}

{
  const { Da, state, advance } = load();
  Da({ connections: [connection("closed", 2740000, 180000000)] });
  advance(1000);
  Da({ connections: [] });
  assertTraffic(state().sectionsWidget.data[0].traffic, 0, 0, "all connections closed");
  console.log("PASS: closing all connections resets the current speed to zero");
}

{
  const { Da, state, advance } = load([
    { code: "tunel-out", sectionName: "tunel", displayName: "tunel", action: "xray" },
    { code: "main", sectionName: "main", displayName: "main", action: "vpn" },
    { code: "ppoe", sectionName: "ppoe", displayName: "ppoe", action: "direct" },
  ]);
  const allConnections = [
    connection("tunel", 100, 1000, "tunel-out"),
    connection("main", 100, 1000, "main"),
    connection("direct", 100, 1000, "direct-out"),
    connection("service", 1000, 10000, "service-out"),
  ];
  Da({ connections: allConnections });
  advance(1000);
  Da({
    connections: [
      connection("tunel", 200, 2000, "tunel-out"),
      connection("main", 300, 3000, "main"),
      connection("direct", 150, 1500, "direct-out"),
      connection("service", 9000, 90000, "service-out"),
    ],
  });
  const total = state().bandwidthWidget.data;
  assertTraffic({ upload: total.up, download: total.down }, 350, 3500, "sum of every configured rule, excluding unmatched service traffic");
  console.log("PASS: the global Traffic widget sums every rule without service traffic or double counting");
}

if (source.includes('${Ie()}/traffic?token=')) {
  throw new Error("The independent sing-box /traffic feed must not overwrite the sum of rules");
}

for (const snippet of [
  '`\\u25B2 ${K(qe)}/s`',
  '`\\u25BC ${K(ht)}/s`',
  '`\\u25B2 ${K(D)}/s`',
  '`\\u25BC ${K(G)}/s`',
  'E("strong",{},_("Downlink")),": ",`${K(ht)}/s`',
  'E("strong",{},_("Uplink")),": ",`${K(qe)}/s`',
]) {
  if (!source.includes(snippet)) {
    throw new Error(`Rate formatting snippet not found: ${snippet}`);
  }
}
console.log("PASS: regular and subscription cards label their values as rates per second");

console.log("All dashboard traffic rate tests passed.");
