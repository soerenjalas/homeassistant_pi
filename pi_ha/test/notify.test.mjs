import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createNotifier } from "../notify.mjs";

async function fakeHaApi() {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(raw || "{}") });
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, requests, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test("notifier is null without a token or when disabled", () => {
  assert.equal(createNotifier({ token: "" }), null);
  assert.equal(createNotifier({ token: "x", enabled: false }), null);
});

test("notifyPending creates a redacted persistent notification with a deep link; dismiss removes it", async () => {
  const { server, requests, baseUrl } = await fakeHaApi();
  try {
    const notifier = createNotifier({
      token: "supervisor-token",
      baseUrl,
      redact: (t) => t.replaceAll("secret-key-123", "[redacted]"),
    });
    assert.equal(notifier.delayMs, 20000);
    await notifier.notifyPending({
      userId: "Admin_1",
      tool: "mcp__homeassistant__set_light",
      input: { entity_id: "light.wohnzimmer", key: "secret-key-123" },
    });
    assert.equal(requests.length, 1);
    const create = requests[0];
    assert.equal(create.method, "POST");
    assert.equal(create.url, "/persistent_notification/create");
    assert.equal(create.auth, "Bearer supervisor-token");
    assert.equal(create.body.notification_id, "pi_approval_admin_1", "id is lowercased and sanitized");
    assert.equal(create.body.title, "Pi: Aktion bestätigen");
    assert.match(create.body.message, /set_light/, "tool prefix stripped");
    assert.match(create.body.message, /light\.wohnzimmer/);
    assert.match(create.body.message, /\[Pi öffnen\]\(\/pi_ha\/\)/, "deep link into the panel");
    assert.doesNotMatch(create.body.message, /secret-key-123/, "secrets redacted");
    assert.match(create.body.message, /\[redacted\]/);

    await notifier.dismiss("Admin_1");
    assert.equal(requests.length, 2);
    assert.equal(requests[1].url, "/persistent_notification/dismiss");
    assert.equal(requests[1].body.notification_id, "pi_approval_admin_1");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("notifier rejects on HA API errors so callers can log and continue", async () => {
  const server = createServer((_req, res) => { res.writeHead(500).end("nope"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const notifier = createNotifier({ token: "t", baseUrl: `http://127.0.0.1:${server.address().port}` });
    await assert.rejects(notifier.notifyPending({ userId: "u", tool: "t", input: {} }), /500/);
    await assert.rejects(notifier.dismiss("u"), /500/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
