import test from "node:test";
import assert from "node:assert/strict";
import { localTools } from "../local-tools.mjs";

const byName = Object.fromEntries(localTools.map((tool) => [tool.name, tool]));
const run = (name, args) => byName[name].execute("test", args);

test("local tools are codemode-exposed, read-only, and auto-allowed", async () => {
  const { toolPolicy } = await import("../security.mjs");
  assert.deepEqual(localTools.map((t) => t.name).sort(), ["convert", "ha_time", "make_csv", "make_table", "stats"]);
  for (const tool of localTools) {
    assert.equal(tool.exposure, "codemode");
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(toolPolicy(tool.name), "allow");
  }
});

test("stats computes exact series statistics and skips nulls", async () => {
  const result = await run("stats", { series: [{ name: "Bad", points: [[3000, 30], [1000, 10], [2000, 20], [4000, null]] }] });
  assert.equal(result.isError, undefined);
  const s = result.structuredContent.series[0];
  assert.equal(s.name, "Bad");
  assert.equal(s.count, 3);
  assert.equal(s.min, 10);
  assert.equal(s.max, 30);
  assert.equal(s.mean, 20);
  assert.equal(s.median, 20);
  assert.equal(s.sum, 60);
  assert.equal(s.stddev, round8(Math.sqrt(200 / 3)));
  assert.deepEqual(s.first, { x: 1000, y: 10 });
  assert.deepEqual(s.last, { x: 3000, y: 30 });
  assert.match(result.content[0].text, /mean=20/);
});

function round8(v) { return Number(v.toPrecision(10)); }

test("stats threshold yields durations and counts in x units", async () => {
  const result = await run("stats", {
    threshold: 15,
    series: [{ points: [[0, 10], [1000, 20], [2000, 20], [3000, null], [4000, 5]] }],
  });
  const s = result.structuredContent.series[0];
  // Intervals: 0→1000 (y=10, below), 1000→2000 (y=20, above), 2000→3000 (y=20, above), 3000→4000 (null, skipped).
  assert.equal(s.aboveMs, 2000);
  assert.equal(s.belowMs, 1000);
  assert.equal(s.totalMs, 4000);
  assert.equal(s.aboveCount, 2);
  assert.equal(s.belowCount, 2);
  assert.equal(s.threshold, 15);
});

test("stats fails closed on invalid input", async () => {
  for (const args of [
    null,
    {},
    { series: [] },
    { series: [{ points: [] }] },
    { series: [{ points: [[1, "x"]] }] },
    { series: [{ points: [["x", 1]] }] },
    { series: [{ points: [[1, null]] }] },
    { series: [{ points: [[1, 2]] }], threshold: "hot" },
    { series: Array.from({ length: 9 }, () => ({ points: [[1, 2]] })) },
    { series: [{ points: Array.from({ length: 10001 }, (_, i) => [i, i]) }] },
  ]) {
    const result = await run("stats", args);
    assert.equal(result.isError, true, JSON.stringify(args).slice(0, 80));
    assert.ok(result.content[0].text.length > 0);
  }
});

test("convert handles affine temperature, factors, and power↔energy with hours", async () => {
  const result = await run("convert", { conversions: [
    { value: 20, from: "c", to: "f" },
    { value: 68, from: "f", to: "c" },
    { value: 300, from: "k", to: "c" },
    { value: 10, from: "km", to: "mi" },
    { value: 2000, from: "w", to: "kwh", hours: 3.5 },
    { value: 7, from: "kwh", to: "w", hours: 3.5 },
    { value: 3600, from: "j", to: "wh" },
    { value: 90, from: "min", to: "s" },
    { value: 5, from: "kg", to: "lb" },
  ] });
  assert.equal(result.isError, undefined);
  const r = result.structuredContent.results;
  assert.equal(r[0].result, 68);
  assert.equal(r[1].result, 20);
  assert.equal(r[2].result, 26.85);
  assert.equal(r[3].result, round8(10 / 1.609344));
  assert.equal(r[4].result, 7);
  assert.equal(r[4].hours, 3.5);
  assert.equal(r[5].result, 2000);
  assert.equal(r[6].result, 1);
  assert.equal(r[7].result, 5400);
  assert.equal(r[8].result, round8(5 / 0.45359237));
  assert.match(result.content[0].text, /20 c → f = 68/);
});

test("convert fails closed on unknown units, dimension mismatch, and missing hours", async () => {
  for (const conversions of [
    [{ value: 1, from: "c", to: "xyz" }],
    [{ value: 1, from: "xyz", to: "c" }],
    [{ value: 1, from: "w", to: "m" }],
    [{ value: 1, from: "w", to: "kwh" }],
    [{ value: 1, from: "kwh", to: "w", hours: 0 }],
    [{ value: "hot", from: "c", to: "f" }],
    [{ value: 1, from: "c" }],
  ]) {
    const result = await run("convert", { conversions });
    assert.equal(result.isError, true, JSON.stringify(conversions));
  }
  assert.equal((await run("convert", { conversions: [] })).isError, true);
  assert.equal((await run("convert", {})).isError, true);
});

test("ha_time formats, parses wall clocks in zones, and breaks down durations", async () => {
  const formatted = await run("ha_time", { action: "format", ms: 0, timeZone: "UTC", locale: "en-US" });
  assert.equal(formatted.structuredContent.iso, "1970-01-01T00:00:00.000Z");
  assert.equal(formatted.structuredContent.weekday, "Thursday");
  assert.match(formatted.structuredContent.local, /1970/);

  const berlin = await run("ha_time", { action: "format", ms: 0, timeZone: "Europe/Berlin", locale: "de-DE" });
  assert.match(berlin.structuredContent.local, /1970/);
  assert.match(berlin.structuredContent.local, /01:00/);

  const parsed = await run("ha_time", { action: "parse", text: "1970-01-01T01:00:00", timeZone: "Europe/Berlin" });
  assert.equal(parsed.structuredContent.ms, 0);
  const parsedIso = await run("ha_time", { action: "parse", text: "1970-01-01T00:00:00Z" });
  assert.equal(parsedIso.structuredContent.ms, 0);
  const parsedDate = await run("ha_time", { action: "parse", text: "1970-01-01", timeZone: "UTC" });
  assert.equal(parsedDate.structuredContent.ms, 0);
  // Summer time: Berlin is UTC+2 in July.
  const summer = await run("ha_time", { action: "parse", text: "2026-07-01 12:00", timeZone: "Europe/Berlin" });
  const roundtrip = await run("ha_time", { action: "format", ms: summer.structuredContent.ms, timeZone: "Europe/Berlin", locale: "en-US" });
  assert.match(roundtrip.structuredContent.local, /12:00/);
  assert.match(roundtrip.structuredContent.local, /July 1, 2026/);

  const duration = await run("ha_time", { action: "duration", ms: 90061000 });
  assert.equal(duration.structuredContent.text, "1d 1h 1m 1s");
  assert.deepEqual(
    [duration.structuredContent.days, duration.structuredContent.hours, duration.structuredContent.minutes, duration.structuredContent.seconds],
    [1, 1, 1, 1],
  );
  assert.equal((await run("ha_time", { action: "duration", ms: -5000 })).structuredContent.text, "-5s");
  assert.equal((await run("ha_time", { action: "duration", ms: 0 })).structuredContent.text, "0ms");
});

test("ha_time fails closed on bad actions, zones, and inputs", async () => {
  for (const args of [
    {},
    { action: "teleport", ms: 0 },
    { action: "format" },
    { action: "format", ms: "now" },
    { action: "format", ms: 0, timeZone: "Mars/Olympus" },
    { action: "format", ms: 0, locale: "xx_INVALID!!" },
    { action: "parse" },
    { action: "parse", text: "yesterday-ish" },
    { action: "parse", text: "2026-13-45T99:99" },
    { action: "duration", ms: 1e16 },
  ]) {
    const result = await run("ha_time", args);
    assert.equal(result.isError, true, JSON.stringify(args));
  }
});

test("make_table validates and returns a fenced table block", async () => {
  const result = await run("make_table", {
    title: "Lichter",
    columns: ["Raum", "An", "Helligkeit"],
    rows: [["Bad", "an", 80], ["Küche", null, 0]],
  });
  assert.equal(result.isError, undefined);
  const match = result.content[0].text.match(/^```table\n([\s\S]+)\n```$/);
  assert.ok(match, "fenced table block");
  const spec = JSON.parse(match[1]);
  assert.equal(spec.version, 1);
  assert.equal(spec.title, "Lichter");
  assert.deepEqual(spec.columns, ["Raum", "An", "Helligkeit"]);
  assert.deepEqual(spec.rows[1], ["Küche", null, 0]);
  assert.equal(spec.filename, undefined);
});

test("make_csv requires a safe filename and appends .csv", async () => {
  const result = await run("make_csv", { columns: ["a"], rows: [[1]], filename: "export" });
  const spec = JSON.parse(result.content[0].text.match(/^```csv\n([\s\S]+)\n```$/)[1]);
  assert.equal(spec.filename, "export.csv");
  assert.equal((await run("make_csv", { columns: ["a"], rows: [[1]] })).isError, true);
  assert.equal((await run("make_csv", { columns: ["a"], rows: [[1]], filename: "../secret" })).isError, true);
  assert.equal((await run("make_csv", { columns: ["a"], rows: [[1]], filename: "a b" })).isError, true);
});

test("tabular tools fail closed on malformed shapes", async () => {
  for (const args of [
    {},
    { columns: [], rows: [[1]] },
    { columns: ["a", "b"], rows: [[1]] },
    { columns: ["a"], rows: [] },
    { columns: ["a"], rows: [["x".repeat(201)]] },
    { columns: Array.from({ length: 13 }, (_, i) => `c${i}`), rows: [[1]] },
    { columns: ["a"], rows: Array.from({ length: 201 }, () => [1]) },
    { columns: ["a"], rows: [[{}]] },
  ]) {
    assert.equal((await run("make_table", args)).isError, true, JSON.stringify(args).slice(0, 60));
  }
});
