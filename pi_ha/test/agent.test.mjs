import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Chat, textContent } from "../agent.mjs";

async function startFakeMcp(tools) {
  const calls = [];
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    let raw = ""; for await (const chunk of req) raw += chunk;
    const rpc = JSON.parse(raw);
    if (!rpc.id) { res.writeHead(202).end(); return; }
    let result;
    if (rpc.method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } };
    else if (rpc.method === "tools/list") result = { tools };
    else if (rpc.method === "tools/call") { calls.push(rpc.params.name); result = { content: [{ type: "text", text: "ok" }] }; }
    else if (rpc.method === "ping") result = {};
    else { res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Unsupported" } })); return; }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, calls, url: `http://127.0.0.1:${server.address().port}/mcp` };
}

async function stopFakeMcp(fake) {
  fake.server.closeAllConnections();
  await new Promise((resolve) => fake.server.close(resolve));
}

async function makeAuthDir() {
  const dir = await mkdtemp(join(tmpdir(), "pi-ha-test-"));
  // Dummy credentials enable SDK initialization only; tests never call OpenAI.
  await writeFile(join(dir, "auth.json"), JSON.stringify({ "openai-codex": {
    type: "oauth", access: "test", refresh: "test", expires: Date.now() + 86400000, accountId: "test",
  } }));
  return dir;
}

function makeExecutor(session) {
  const codemode = session.agent.state.tools.find((tool) => tool.name === "codemode");
  return (code) => {
    session.sessionManager.appendMessage({
      role: "assistant", content: [{ type: "toolCall", id: "test", name: "codemode", arguments: { code } }],
      api: session.model.api, provider: "openai-codex", model: session.model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "toolUse", timestamp: Date.now(),
    });
    session.refreshContext();
    return codemode.execute("test", { code }, AbortSignal.timeout(15000));
  };
}

async function waitForTools(session, prefix, count) {
  for (let i = 0; i < 200 && session.getAllTools().filter((tool) => tool.name.startsWith(prefix)).length < count; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(session.getAllTools().filter((tool) => tool.name.startsWith(prefix)).length, count);
}

async function waitForApproval(chat) {
  for (let i = 0; i < 100 && !chat.approvals.list().length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(chat.approvals.list().length, 1);
  return chat.approvals.list()[0];
}

test("SDK codemode reaches HA MCP and web search; writes and fetch need approval, shell is blocked", { timeout: 40000 }, async () => {
  const ha = await startFakeMcp([
    { name: "get_status", description: "Read home state", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
    { name: "set_light", description: "Change light", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false } },
  ]);
  const web = await startFakeMcp([
    { name: "web_search_exa", description: "Search the web", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true, openWorldHint: true } },
    { name: "web_fetch_exa", description: "Fetch pages", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true, openWorldHint: true } },
  ]);
  const dir = await makeAuthDir(); let chat;
  try {
    chat = await new Chat(dir, { model: "gpt-6.1-sol", mcpUrl: ha.url, haToken: "test", websearchUrl: web.url }).init();
    const session = await chat.getSession();
    assert.equal(session.model.id, "gpt-6.1-sol");
    assert.deepEqual(session.getActiveToolNames(), ["codemode"]);
    await waitForTools(session, "mcp__homeassistant__", 2);
    await waitForTools(session, "mcp__websearch__", 2);
    const status = await chat.status();
    assert.equal(status.mcpTools, 2);
    assert.equal(status.webSearch.tools, 2);
    assert.equal(status.webSearch.backend, "127.0.0.1");
    assert.equal(status.memoryCount, 0, "memory store starts empty");
    const execute = makeExecutor(session);
    const read = await execute('text(await tools.mcp__homeassistant__get_status({}));');
    assert.match(JSON.stringify(read.content), /Script completed/);
    assert.deepEqual(ha.calls, ["get_status"]);
    const write = execute('text(await tools.mcp__homeassistant__set_light({}));');
    const writeApproval = await waitForApproval(chat);
    assert.equal(writeApproval.tool, "mcp__homeassistant__set_light");
    assert.deepEqual(ha.calls, ["get_status"], "write must not execute while waiting");
    chat.approvals.answer(writeApproval.id, true);
    await write;
    assert.deepEqual(ha.calls, ["get_status", "set_light"]);
    const denied = execute('text(await tools.mcp__homeassistant__set_light({}));');
    const denyApproval = await waitForApproval(chat);
    chat.approvals.cancel(); await denied;
    assert.deepEqual(ha.calls, ["get_status", "set_light"]);
    // Web search runs without approval by exact tool name.
    const search = await execute('text(await tools.mcp__websearch__web_search_exa({}));');
    assert.match(JSON.stringify(search.content), /Script completed/);
    assert.deepEqual(web.calls, ["web_search_exa"]);
    assert.equal(chat.approvals.list().length, 0);
    // Fetch requires approval even though the server annotates it read-only.
    const fetch = execute('text(await tools.mcp__websearch__web_fetch_exa({}));');
    const fetchApproval = await waitForApproval(chat);
    assert.equal(fetchApproval.tool, "mcp__websearch__web_fetch_exa");
    assert.deepEqual(web.calls, ["web_search_exa"], "fetch must not execute while waiting");
    chat.approvals.answer(fetchApproval.id, true);
    await fetch;
    assert.deepEqual(web.calls, ["web_search_exa", "web_fetch_exa"]);
    const shell = await execute('text(await tools.bash({command: "echo unsafe"}));');
    assert.doesNotMatch(JSON.stringify(shell.content), /"output":"unsafe/);
    assert.match(JSON.stringify(shell.content), /not permitted|not a function|Unknown|not callable|not available|does not exist/i);
    // Local tools: scripts receive structuredContent (outputSchema), need no approval, and errors reject.
    assert.equal(chat.approvals.list().length, 0);
    const stats = await execute('const s = await tools.stats({series:[{name:"t",points:[[1000,10],[2000,20],[3000,30]]}]}); text(`mean=${s.series[0].mean} max=${s.series[0].max}`);');
    assert.match(JSON.stringify(stats.content), /mean=20 max=30/);
    const converted = await execute('const c = await tools.convert({conversions:[{value:20,from:"c",to:"f"},{value:2000,from:"w",to:"kwh",hours:3.5}]}); text(c.results.map((r) => r.result).join(","));');
    assert.match(JSON.stringify(converted.content), /68,7/);
    const timed = await execute('const t = await tools.ha_time({action:"duration",ms:90061000}); text(t.text);');
    assert.match(JSON.stringify(timed.content), /1d 1h 1m 1s/);
    const table = await execute('text(await tools.make_table({columns:["Raum","An"],rows:[["Bad","an"]]}));');
    assert.match(JSON.stringify(table.content), /```table/);
    const csv = await execute('text(await tools.make_csv({columns:["a"],rows:[[1]],filename:"export"}));');
    assert.match(JSON.stringify(csv.content), /```csv/);
    assert.match(JSON.stringify(csv.content), /export\.csv/);
    const caught = await execute('try { await tools.stats({series:[]}); text("no error"); } catch (e) { text("caught: " + e.message); }');
    assert.match(JSON.stringify(caught.content), /caught: /);
    assert.equal(chat.approvals.list().length, 0, "local tools never request approval");
    // Automatic memory: auto-allowed tools with structured results, per-user SQLite store.
    const saved = await execute('const r = await tools.memory_save({fact:"User prefers 21 degrees in the basement", tags:"preference, heating"}); text(`id=${r.id} deduped=${r.deduped}`);');
    assert.match(JSON.stringify(saved.content), /id=\d+ deduped=false/);
    const dup = await execute('const r = await tools.memory_save({fact:"User prefers 21 degrees in the basement", tags:"preference, heating"}); text(`deduped=${r.deduped}`);');
    assert.match(JSON.stringify(dup.content), /deduped=true/, "identical fact reinforces instead of duplicating");
    assert.equal((await chat.status()).memoryCount, 1);
    const recalled = chat.memory.buildTurnBlock("what temperature does the user like in the basement?", new Set());
    assert.match(recalled, /Recalled memories/);
    assert.match(recalled, /21 degrees in the basement/);
    const forgotten = await execute('const r = await tools.memory_forget({match:"basement"}); text(`n=${r.forgotten}`);');
    assert.match(JSON.stringify(forgotten.content), /n=1/);
    assert.equal((await chat.status()).memoryCount, 0);
    assert.equal(chat.approvals.list().length, 0, "memory tools never request approval");
    const openai = chat.listModels().find((group) => group.provider === "openai-codex");
    const nextModel = openai.models.find((model) => model.id === "gpt-6.3-astra");
    assert.ok(nextModel);
    const messagesBefore = session.messages.length;
    await chat.selectModel(`openai-codex/${nextModel.id}`);
    assert.equal(chat.session, session, "model switching must preserve the conversation");
    assert.equal(session.model.id, nextModel.id);
    assert.equal(session.messages.length, messagesBefore);
    await assert.rejects(chat.selectModel("not-a-real-model"), /Unknown/);
    chat.busy = true;
    await assert.rejects(chat.selectModel(`openai-codex/${nextModel.id}`), /Stop the current/);
    chat.busy = false;
    await chat.runtime.setRuntimeApiKey("mistral", "test-only-key");
    const mistralGroup = chat.listModels().find((group) => group.provider === "mistral");
    assert.ok(mistralGroup?.models.length > 0, "Mistral group appears after runtime key");
    const mistralModel = mistralGroup.models[0];
    await chat.selectModel(`mistral/${mistralModel.id}`);
    assert.equal(session.model.provider, "mistral");
    const restored = await new Chat(dir, chat.config).init();
    assert.deepEqual(restored.selectedModel, { provider: "mistral", model: mistralModel.id });
  } finally {
    if (chat?.session) await chat.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    chat?.session?.dispose();
    await stopFakeMcp(ha); await stopFakeMcp(web);
    await rm(dir, { recursive: true, force: true });
  }
});

test("concurrent getSession calls share one in-flight initialization", { timeout: 40000 }, async () => {
  const ha = await startFakeMcp([
    { name: "get_status", description: "Read home state", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  ]);
  const dir = await makeAuthDir(); let chat;
  try {
    chat = await new Chat(dir, { model: "gpt-6.1-sol", mcpUrl: ha.url }).init();
    // Without memoization each call would build its own session on the same directory.
    const [a, b, c] = await Promise.all([chat.getSession(), chat.getSession(), chat.getSession()]);
    assert.equal(a, b);
    assert.equal(b, c);
    assert.equal(a, chat.session);
    await waitForTools(chat.session, "mcp__homeassistant__", 1);
    // New Chat still produces a fresh, distinct session after the in-flight init settled.
    const previous = chat.session;
    await chat.newConversation();
    assert.ok(chat.session);
    assert.notEqual(chat.session, previous);
  } finally {
    if (chat?.session) await chat.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    chat?.session?.dispose();
    await stopFakeMcp(ha);
    await rm(dir, { recursive: true, force: true });
  }
});

test("memory_enabled: false disables the memory store and its tools", { timeout: 40000 }, async () => {
  const ha = await startFakeMcp([
    { name: "get_status", description: "Read home state", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  ]);
  const dir = await makeAuthDir(); let chat;
  try {
    chat = await new Chat(dir, { model: "gpt-6.1-sol", mcpUrl: ha.url, memoryEnabled: false }).init();
    assert.equal(chat.memory, null);
    const session = await chat.getSession();
    await waitForTools(session, "mcp__homeassistant__", 1);
    assert.equal((await chat.status()).memoryCount, null);
    const execute = makeExecutor(session);
    const result = await execute('try { await tools.memory_save({fact:"hello world test"}); text("unexpected"); } catch (e) { text("blocked: " + e.message); }');
    assert.match(JSON.stringify(result.content), /blocked:/, "memory tools are not registered when disabled");
  } finally {
    if (chat?.session) await chat.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    chat?.session?.dispose();
    await stopFakeMcp(ha);
    await rm(dir, { recursive: true, force: true });
  }
});

test("textContent marks image parts without leaking image data into status polls", () => {
  assert.equal(textContent({ content: "plain" }), "plain");
  assert.equal(
    textContent({ content: [{ type: "text", text: "look at this" }, { type: "image", data: "SECRET-BASE64", mimeType: "image/jpeg" }] }),
    "look at this\n[Bild]",
  );
  assert.equal(textContent({ content: [{ type: "image", data: "SECRET-BASE64", mimeType: "image/png" }] }), "[Bild]");
  assert.doesNotMatch(textContent({ content: [{ type: "image", data: "SECRET-BASE64", mimeType: "image/png" }] }), /SECRET/);
});

test("run passes images through to session.prompt", { timeout: 40000 }, async () => {
  const ha = await startFakeMcp([
    { name: "get_status", description: "Read home state", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  ]);
  const dir = await makeAuthDir(); let chat;
  try {
    chat = await new Chat(dir, { model: "gpt-6.1-sol", mcpUrl: ha.url }).init();
    const session = await chat.getSession();
    await waitForTools(session, "mcp__homeassistant__", 1);
    const calls = [];
    session.prompt = async (text, options) => { calls.push({ text, options }); };
    const images = [{ type: "image", data: "/9j/4AAQ", mimeType: "image/jpeg" }];
    await chat.run("describe this", images);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].text, "describe this");
    assert.deepEqual(calls[0].options.images, images);
    assert.equal(chat.busy, false, "busy cleared after the run");
    await chat.run("", images);
    assert.equal(calls[1].text, "", "image-only messages flow through with empty text");
    assert.deepEqual(calls[1].options.images, images);
  } finally {
    if (chat?.session) await chat.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    chat?.session?.dispose();
    await stopFakeMcp(ha);
    await rm(dir, { recursive: true, force: true });
  }
});

test("pending approvals notify via HA after the delay and dismiss on resolution", { timeout: 40000 }, async () => {
  const ha = await startFakeMcp([
    { name: "set_light", description: "Change light", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false } },
  ]);
  const dir = await makeAuthDir(); let chat;
  try {
    const events = [];
    const notifier = {
      delayMs: 150,
      notifyPending: async (n) => { events.push(["notify", n]); },
      dismiss: async (u) => { events.push(["dismiss", u]); },
    };
    chat = await new Chat(dir, { model: "gpt-6.1-sol", mcpUrl: ha.url, notifier }, "Admin_1").init();
    const session = await chat.getSession();
    await waitForTools(session, "mcp__homeassistant__", 1);
    const execute = makeExecutor(session);

    // Slow approval: notification fires after the delay, dismiss on answer.
    const slow = execute('text(await tools.mcp__homeassistant__set_light({}));');
    const approval = await waitForApproval(chat);
    await new Promise((r) => setTimeout(r, 400)); // past the 150ms delay, still pending
    assert.deepEqual(events.map((e) => e[0]), ["notify"]);
    assert.equal(events[0][1].userId, "Admin_1");
    assert.equal(events[0][1].tool, "mcp__homeassistant__set_light");
    chat.approvals.answer(approval.id, true);
    await slow;
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(events.map((e) => e[0]), ["notify", "dismiss"]);
    assert.equal(events[1][1], "Admin_1");

    // Fast approval: answered well before the delay — no notification at all.
    events.length = 0;
    const fast = execute('text(await tools.mcp__homeassistant__set_light({}));');
    const fastApproval = await waitForApproval(chat);
    chat.approvals.answer(fastApproval.id, true);
    await fast;
    await new Promise((r) => setTimeout(r, 400)); // past the delay; the timer was cleared
    assert.deepEqual(events, [], "no notification when answered quickly");
  } finally {
    if (chat?.session) await chat.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    chat?.session?.dispose();
    await stopFakeMcp(ha);
    await rm(dir, { recursive: true, force: true });
  }
});

test("approval cards are enriched with friendly names and current state", { timeout: 40000 }, async () => {
  const ha = await startFakeMcp([
    { name: "set_light", description: "Change light", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false } },
  ]);
  const dir = await makeAuthDir(); let chat;
  try {
    const lookups = [];
    const haClient = {
      getState: async (entityId) => {
        lookups.push(entityId);
        return { entity_id: entityId, state: "off", friendly_name: "Wohnzimmer Lampe", unit: null };
      },
    };
    chat = await new Chat(dir, { model: "gpt-6.1-sol", mcpUrl: ha.url, haClient }).init();
    const session = await chat.getSession();
    await waitForTools(session, "mcp__homeassistant__", 1);
    const execute = makeExecutor(session);
    const write = execute('text(await tools.mcp__homeassistant__set_light({entity_id:"light.wohnzimmer", state:"on"}));');
    const approval = await waitForApproval(chat);
    // Enrichment is async and best-effort: wait for the context to attach.
    let enriched = null;
    for (let i = 0; i < 100 && !enriched; i++) {
      await new Promise((r) => setTimeout(r, 20));
      enriched = chat.approvals.list()[0]?.context ?? null;
    }
    assert.ok(enriched, "context attached while pending");
    assert.deepEqual(lookups, ["light.wohnzimmer"]);
    assert.equal(enriched.entities[0].friendly_name, "Wohnzimmer Lampe");
    assert.equal(enriched.entities[0].state, "off");
    const status = await chat.status();
    assert.equal(status.approvals[0].context.entities[0].friendly_name, "Wohnzimmer Lampe", "status carries context");
    chat.approvals.answer(approval.id, true);
    await write;
    assert.equal(chat.approvals.list().length, 0);
  } finally {
    if (chat?.session) await chat.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    chat?.session?.dispose();
    await stopFakeMcp(ha);
    await rm(dir, { recursive: true, force: true });
  }
});

test("an unreachable websearch server does not block chat", { timeout: 40000 }, async () => {
  const ha = await startFakeMcp([
    { name: "get_status", description: "Read home state", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  ]);
  const dir = await makeAuthDir(); let chat;
  try {
    // Port 1 refuses connections immediately; the websearch server can never connect.
    chat = await new Chat(dir, { model: "gpt-6.1-sol", mcpUrl: ha.url, websearchUrl: "http://127.0.0.1:1/mcp" }).init();
    const session = await chat.getSession();
    await waitForTools(session, "mcp__homeassistant__", 1);
    assert.equal(session.getAllTools().filter((tool) => tool.name.startsWith("mcp__websearch__")).length, 0);
    const execute = makeExecutor(session);
    const read = await execute('text(await tools.mcp__homeassistant__get_status({}));');
    assert.match(JSON.stringify(read.content), /Script completed/);
    assert.deepEqual(ha.calls, ["get_status"]);
    const status = await chat.status();
    assert.equal(status.mcpTools, 1);
    assert.equal(status.webSearch.tools, 0);
  } finally {
    if (chat?.session) await chat.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    chat?.session?.dispose();
    await stopFakeMcp(ha);
    await rm(dir, { recursive: true, force: true });
  }
});
