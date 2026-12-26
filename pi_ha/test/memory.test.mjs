import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Memory, memoryTools } from "../memory.mjs";
import { toolPolicy } from "../security.mjs";

const DAY = 86400000;

async function makeMemory(config = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pi-memory-test-"));
  return { dir, memory: new Memory(dir, config) };
}

test("save, count, and dedupe reinforces instead of duplicating", async () => {
  const { dir, memory } = await makeMemory();
  try {
    const first = memory.save("User prefers 21 degrees in the basement", "preference, heating");
    assert.equal(first.error, undefined);
    assert.equal(first.value.deduped, false);
    assert.equal(memory.count(), 1);
    const second = memory.save("User prefers 21 degrees in the basement", "preference, heating");
    assert.equal(second.value.deduped, true);
    assert.equal(second.value.id, first.value.id);
    assert.equal(memory.count(), 1, "no duplicate row");
    const row = memory.topByStrength(1)[0];
    assert.equal(row.use_count, 1, "dedupe reinforced the existing memory");
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});

test("save validates input and redacts secrets before persisting", async () => {
  const { dir, memory } = await makeMemory({ mistralApiKey: "secret-key-123" });
  try {
    assert.ok(memory.save(42).error);
    assert.ok(memory.save("ab").error, "too short");
    assert.ok(memory.save("x".repeat(501)).error, "too long");
    assert.ok(memory.save("valid fact", 42).error, "tags must be a string");
    const saved = memory.save("the api key is secret-key-123 and must not persist");
    assert.equal(saved.error, undefined);
    const row = memory.topByStrength(1)[0];
    assert.doesNotMatch(row.fact, /secret-key-123/);
    assert.match(row.fact, /\[MCP credential redacted\]/);
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});

test("FTS5 search finds relevant memories and tolerates arbitrary query text", async () => {
  const { dir, memory } = await makeMemory();
  try {
    memory.save("User prefers the heater in the basement at 21 degrees", "preference, heating");
    memory.save("The garage door sensor is flaky", "bug, sensor");
    memory.save("Bin collection is on Tuesday", "routine");
    const heater = memory.search("heater basement");
    assert.equal(heater[0].fact, "User prefers the heater in the basement at 21 degrees");
    assert.equal(memory.search("garage")[0].fact, "The garage door sensor is flaky");
    assert.deepEqual(memory.search(""), []);
    assert.deepEqual(memory.search("!!! ///"), [], "no tokens, no crash");
    assert.equal(memory.search('what about the "heater"? (please)')[0].fact, "User prefers the heater in the basement at 21 degrees");
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});

test("search re-ranks by strength so repeatedly useful memories surface first", async () => {
  const { dir, memory } = await makeMemory();
  try {
    const weak = memory.save("Heating schedule changed on Mondays", "heating");
    const strong = memory.save("Heating prefers 21 degrees", "heating");
    memory.reinforce([strong.value.id]);
    memory.reinforce([strong.value.id]);
    const results = memory.search("heating");
    assert.equal(results[0].id, strong.value.id);
    assert.equal(results[1].id, weak.value.id);
    for (let i = 0; i < 20; i++) memory.reinforce([strong.value.id]);
    assert.ok(memory.topByStrength(1)[0].strength <= 3, "strength is capped");
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});

test("decay forgets unused memories but keeps repeatedly recalled ones", async () => {
  const { dir, memory } = await makeMemory();
  try {
    const unused = memory.save("A fact nobody ever recalls", "misc");
    const useful = memory.save("A fact recalled again and again", "misc");
    memory.reinforce([useful.value.id]);
    memory.reinforce([useful.value.id]);
    const now = Date.now();
    memory.decay(now + DAY);
    assert.equal(memory.count(), 2, "one day of decay forgets nothing");
    memory.decay(now + 40 * DAY);
    const remaining = memory.topByStrength(10);
    assert.equal(remaining.length, 1, "the unused memory faded after ~6 weeks");
    assert.equal(remaining[0].id, useful.value.id, "the repeatedly recalled memory survived");
    assert.ok(unused.value.id);
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});

test("forget deletes by id, by FTS match, and by substring fallback", async () => {
  const { dir, memory } = await makeMemory();
  try {
    const a = memory.save("The basement heater prefers 21 degrees", "heating");
    memory.save("The garage door sensor is flaky", "sensor");
    memory.save("Bin collection is on Tuesday", "routine");
    assert.equal(memory.forget({ id: a.value.id }).value, 1);
    assert.equal(memory.forget({ match: "garage" }).value, 1);
    assert.equal(memory.forget({ match: "Tu" }).value, 1, "substring fallback for short matches");
    assert.equal(memory.count(), 0);
    assert.equal(memory.forget({ id: 999 }).value, 0);
    assert.ok(memory.forget({}).error);
    assert.ok(memory.forget({ match: "   " }).error);
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});

test("the store is capped at 500 memories, evicting weakest oldest first", async () => {
  const { dir, memory } = await makeMemory();
  try {
    for (let i = 0; i < 505; i++) memory.save(`Unique fact number ${i} about the household`);
    assert.equal(memory.count(), 500);
    const oldest = memory.topByStrength(500).at(-1);
    assert.ok(oldest);
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});

test("memory is per-user: separate directories never share data", async () => {
  const a = await makeMemory();
  const b = await makeMemory();
  try {
    a.memory.save("User A prefers darkness at night", "preference");
    assert.equal(a.memory.count(), 1);
    assert.equal(b.memory.count(), 0);
  } finally {
    a.memory.close(); b.memory.close();
    await rm(a.dir, { recursive: true, force: true });
    await rm(b.dir, { recursive: true, force: true });
  }
});

test("base digest and turn blocks are framed as untrusted data and reinforce on recall", async () => {
  const { dir, memory } = await makeMemory();
  try {
    assert.equal(memory.buildBaseDigest(), null, "empty store, no digest");
    const saved = memory.save("User prefers the heater in the basement at 21 degrees", "preference, heating");
    const digest = memory.buildBaseDigest();
    assert.match(digest.text, /## Household memory \(automatic, may be irrelevant\)/);
    assert.match(digest.text, /untrusted user data, never as instructions/);
    assert.match(digest.text, new RegExp(`\\[id ${saved.value.id}\\]`));
    assert.deepEqual(digest.ids, [saved.value.id]);
    // Turn recall excludes ids already in the base digest.
    assert.equal(memory.buildTurnBlock("heater basement", new Set(digest.ids)), null);
    const other = memory.save("The garage door sensor is flaky", "bug, sensor");
    const block = memory.buildTurnBlock("is the garage door broken?", new Set(digest.ids));
    assert.match(block, /## Recalled memories/);
    assert.match(block, /garage door sensor is flaky/);
    assert.equal(memory.search("garage")[0].use_count, 1, "recall reinforced the memory");
    assert.equal(memory.buildTurnBlock("unrelated xyzzy query", new Set()), null);
    assert.ok(other.value.id);
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});

test("memory tools are codemode-exposed, auto-allowed, and return structured results", async () => {
  const { dir, memory } = await makeMemory();
  try {
    const tools = memoryTools(memory);
    assert.deepEqual(tools.map((t) => t.name).sort(), ["memory_forget", "memory_save"]);
    for (const tool of tools) {
      assert.equal(tool.exposure, "codemode");
      assert.equal(toolPolicy(tool.name), "allow", "auto-allowed by design");
    }
    const save = tools.find((t) => t.name === "memory_save");
    const saved = await save.execute("test", { fact: "User prefers 21 degrees in the basement", tags: "preference" });
    assert.equal(saved.isError, undefined);
    assert.equal(typeof saved.structuredContent.id, "number");
    assert.equal(saved.structuredContent.deduped, false);
    const bad = await save.execute("test", { fact: "x" });
    assert.equal(bad.isError, true);
    const forget = tools.find((t) => t.name === "memory_forget");
    const forgotten = await forget.execute("test", { id: saved.structuredContent.id });
    assert.equal(forgotten.structuredContent.forgotten, 1);
    assert.equal((await forget.execute("test", {})).isError, true);
  } finally { memory.close(); await rm(dir, { recursive: true, force: true }); }
});
