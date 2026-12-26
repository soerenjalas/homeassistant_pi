import test from "node:test";
import assert from "node:assert/strict";
import { mcpConfig, websearchConfig, redactMcpText, parseModelRef } from "../mcp-config.mjs";

test("empty MCP URL preserves built-in mode; custom URL never receives the Supervisor token", () => {
  const env = { SUPERVISOR_TOKEN: "do-not-forward" };
  const builtin = mcpConfig({}, env);
  assert.equal(builtin.mcpUrl, "http://supervisor/core/api/mcp");
  assert.equal(builtin.mcpHeaders.Authorization, "Bearer do-not-forward");
  assert.deepEqual(mcpConfig({ mcp_url: "" }, env), builtin);
  const custom = mcpConfig({ mcp_url: " http://ha-mcp:9583/private_test-secret " }, env);
  assert.equal(custom.mcpBackend, "HA-MCP");
  assert.deepEqual(custom.mcpHeaders, {});
  assert.equal(JSON.stringify(custom).includes(env.SUPERVISOR_TOKEN), false);
  assert.equal(custom.mcpUrl, "http://ha-mcp:9583/private_test-secret");
  assert.doesNotMatch(redactMcpText(`failed at ${custom.mcpUrl} and /private_test-secret`, custom), /private_test-secret/);
  assert.doesNotMatch(redactMcpText(builtin.mcpHeaders.Authorization, builtin), /do-not-forward/);
});

test("model refs parse provider/id and reject malformed values; API keys are redacted", () => {
  assert.deepEqual(parseModelRef("mistral/mistral-small-latest"), { provider: "mistral", model: "mistral-small-latest" });
  for (const value of [null, 5, "model", "/model", "provider/", "bad provider/x", "a/b c"]) assert.equal(parseModelRef(value), null);
  const config = { mcpUrl: "http://x/private_abc", mistralApiKey: "mistral-secret-key" };
  assert.doesNotMatch(redactMcpText("leak: mistral-secret-key", config), /mistral-secret-key/);
});

test("invalid custom endpoints fail rather than falling back", () => {
  for (const value of [12, "not a URL", "file:///tmp/secret", "http://user:password@ha/mcp", "https://ha/mcp#secret"]) {
    assert.throws(() => mcpConfig({ mcp_url: value }, { SUPERVISOR_TOKEN: "test" }));
  }
});

test("websearch URL defaults to Exa search-only, empty disables, keys are redacted", () => {
  assert.equal(websearchConfig({}, {}).websearchUrl, "https://mcp.exa.ai/mcp?tools=web_search_exa");
  assert.equal(websearchConfig({ websearch_url: "" }, {}).websearchUrl, null);
  assert.equal(websearchConfig({ websearch_url: "   " }, {}).websearchUrl, null);
  assert.equal(websearchConfig({}, { PI_HA_WEBSEARCH_URL: "" }).websearchUrl, null);
  const custom = websearchConfig({ websearch_url: " https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa&exaApiKey=secret-key-123 " }, {});
  assert.match(custom.websearchUrl, /exaApiKey=secret-key-123/);
  const redacted = redactMcpText(`failed at ${custom.websearchUrl} with key secret-key-123`, custom);
  assert.doesNotMatch(redacted, /secret-key-123/);
  assert.doesNotMatch(redacted, /exaApiKey/);
  // Plain parameters are not secrets: tool names stay readable in status and approvals.
  const plain = websearchConfig({}, {});
  assert.match(redactMcpText("tool mcp__websearch__web_search_exa failed", plain), /web_search_exa/);
  for (const value of [12, "not a URL", "file:///tmp/secret", "https://user:pw@mcp.exa.ai/mcp", "https://mcp.exa.ai/mcp#frag"]) {
    assert.throws(() => websearchConfig({ websearch_url: value }, {}));
  }
});
