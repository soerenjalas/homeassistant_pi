import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHaClient, extractEntityIds } from "../ha-client.mjs";

test("extractEntityIds collects entity ids from nested input and ignores other strings", () => {
  const input = {
    entity_id: "light.wohnzimmer",
    target: { entity_id: ["light.kueche", "switch.garage"] },
    data: { temperature: 21, note: "not an entity", url: "https://example.com/x", deep: [{ entity_id: "climate.bad" }] },
    weird: "api.example.com",
    also: "a.b",
  };
  assert.deepEqual(extractEntityIds(input).sort(), ["climate.bad", "light.kueche", "light.wohnzimmer", "switch.garage"].sort());
  assert.deepEqual(extractEntityIds("light.einzel"), ["light.einzel"]);
  assert.deepEqual(extractEntityIds(null), []);
  assert.deepEqual(extractEntityIds(42), []);
});

async function fakeHa(states = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    requests.push(req.url);
    const id = decodeURIComponent(req.url.replace("/states/", ""));
    if (states[id]) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(states[id]));
    } else {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, requests, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test("createHaClient is null without a token", () => {
  assert.equal(createHaClient({ token: "" }), null);
});

test("getState parses friendly name, state, and unit; caches for the TTL", async () => {
  const { server, requests, baseUrl } = await fakeHa({
    "light.wohnzimmer": {
      entity_id: "light.wohnzimmer",
      state: "off",
      attributes: { friendly_name: "Wohnzimmer Lampe", unit_of_measurement: "lx" },
    },
  });
  try {
    const client = createHaClient({ token: "tok", baseUrl, cacheTtlMs: 60000 });
    const state = await client.getState("light.wohnzimmer");
    assert.deepEqual(state, {
      entity_id: "light.wohnzimmer",
      state: "off",
      friendly_name: "Wohnzimmer Lampe",
      unit: "lx",
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0], "/states/light.wohnzimmer");
    const again = await client.getState("light.wohnzimmer");
    assert.deepEqual(again, state);
    assert.equal(requests.length, 1, "second call served from cache");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("getState returns null for unknown entities and caches the miss", async () => {
  const { server, requests, baseUrl } = await fakeHa({});
  try {
    const client = createHaClient({ token: "tok", baseUrl, cacheTtlMs: 60000 });
    assert.equal(await client.getState("light.gibt_nicht"), null);
    assert.equal(await client.getState("light.gibt_nicht"), null);
    assert.equal(requests.length, 1, "negative result cached too");
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
