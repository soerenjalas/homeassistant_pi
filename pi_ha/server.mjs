import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Chat } from "./agent.mjs";
import { requireUser } from "./security.mjs";
import { mcpConfig, websearchConfig, haApiConfig, redactMcpText } from "./mcp-config.mjs";
import { validateImages } from "./image-input.mjs";
import { createNotifier } from "./notify.mjs";
import { createHaClient } from "./ha-client.mjs";

process.umask(0o077);
const options = JSON.parse(await readFile(process.env.PI_HA_OPTIONS || "/data/options.json", "utf8"));
if (!Array.isArray(options.allowed_user_ids) || options.allowed_user_ids.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))) {
  throw new Error("allowed_user_ids must be a list of HA user IDs");
}
if (typeof options.model !== "string" || !/^[a-zA-Z0-9._-]{1,100}$/.test(options.model)) throw new Error("Invalid model ID");
if (options.mistral_api_key !== "" && (typeof options.mistral_api_key !== "string" || !/^[!-~]{8,256}$/.test(options.mistral_api_key))) {
  throw new Error("mistral_api_key must be 8–256 printable characters without whitespace");
}
const dataDir = process.env.PI_HA_DATA || "/data/users";
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const config = {
  model: options.model,
  ...mcpConfig(options),
  ...websearchConfig(options),
  memoryEnabled: options.memory_enabled !== false,
  mistralApiKey: typeof options.mistral_api_key === "string" && options.mistral_api_key ? options.mistral_api_key : null,
};
const haApi = haApiConfig();
config.notifier = createNotifier({
  token: haApi.token,
  baseUrl: haApi.baseUrl,
  enabled: options.notify_enabled !== false,
  redact: (text) => redactMcpText(text, config),
});
config.haClient = createHaClient({ token: haApi.token, baseUrl: haApi.baseUrl });
const assets = new Map(await Promise.all([
  ["/", "index.html", "text/html; charset=utf-8"],
  ["/app.js", "app.js", "text/javascript; charset=utf-8"],
  ["/markdown.js", "markdown.js", "text/javascript; charset=utf-8"],
  ["/charts.js", "charts.js", "text/javascript; charset=utf-8"],
  ["/tables.js", "tables.js", "text/javascript; charset=utf-8"],
  ["/message-list.js", "message-list.js", "text/javascript; charset=utf-8"],
  ["/style.css", "style.css", "text/css; charset=utf-8"],
].map(async ([route, file, type]) => [route, { type, data: await readFile(new URL(`public/${file}`, import.meta.url)) }])));
const vendorTypes = new Map([["/vendor/uplot.css", "text/css; charset=utf-8"]]);
for (const [route, file] of [
  ["/vendor/marked.js", "marked/lib/marked.esm.js"],
  ["/vendor/purify.js", "dompurify/dist/purify.es.mjs"],
  ["/vendor/uplot.js", "uplot/dist/uPlot.esm.js"],
  ["/vendor/uplot.css", "uplot/dist/uPlot.min.css"],
]) assets.set(route, { type: vendorTypes.get(route) ?? "text/javascript; charset=utf-8", data: await readFile(new URL(`node_modules/${file}`, import.meta.url)) });
const chats = new Map();
async function getChat(user) {
  if (!chats.has(user)) {
    // Store the raw init promise: a caller-side timeout must not abandon it, or the next
    // request would build a second Chat (and ModelRuntime) over the same auth.json, racing
    // OAuth token refreshes. Genuine failures still evict so a later request retries fresh.
    const promise = new Chat(join(dataDir, user), config, user).init();
    chats.set(user, promise);
    promise.catch(() => { if (chats.get(user) === promise) chats.delete(user); });
  }
  return Promise.race([
    chats.get(user),
    new Promise((_, reject) => setTimeout(() => reject(new Error("App-Initialisierung dauert über 15 s")), 15000)),
  ]);
}
async function jsonBody(request, maxBytes = 65536) {
  let size = 0; const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw Object.assign(new Error("Invalid JSON body"), { status: 400 }); }
}
function json(response, code, value) {
  response.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

const server = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'");
  try {
    const user = requireUser(request, options.allowed_user_ids);
    const path = new URL(request.url, "http://localhost").pathname;
    if (request.method === "GET" && assets.has(path)) {
      const asset = assets.get(path);
      response.writeHead(200, { "Content-Type": asset.type }); response.end(asset.data); return;
    }
    if (!["GET", "POST"].includes(request.method)) { json(response, 405, { error: "Method not allowed" }); return; }
    const chat = await getChat(user);
    if (request.method === "GET" && path === "/api/models") { json(response, 200, { groups: chat.listModels() }); return; }
    if (request.method === "GET" && path === "/api/status") { json(response, 200, await chat.status()); return; }
    if (request.method !== "POST") { json(response, 404, { error: "Not found" }); return; }
    // Prompt bodies may carry base64 images; all other endpoints keep the small default cap.
    const body = await jsonBody(request, path === "/api/prompt" ? 12 * 1024 * 1024 : 65536);
    if (path === "/api/prompt") {
      const images = validateImages(body.images);
      if (images.error) { json(response, 400, { error: images.error }); return; }
      const text = typeof body.message === "string" ? body.message.trim() : "";
      if (text.length > 20000 || (!text && !images.value.length)) {
        json(response, 400, { error: "Message must contain text (up to 20000 characters) or up to 4 images" }); return;
      }
      if (chat.busy || chat.login.active) { json(response, 409, { error: "A request is already active" }); return; }
      void chat.run(text, images.value);
    } else if (path === "/api/stop") {
      await chat.stop();
    } else if (path === "/api/new") {
      await chat.newConversation();
    } else if (path === "/api/login") {
      chat.startLogin();
    } else if (path === "/api/model") {
      if (typeof body.model !== "string" || body.model.length > 200) { json(response, 400, { error: "Invalid model" }); return; }
      await chat.selectModel(body.model);
    } else if (path === "/api/approval") {
      if (typeof body.id !== "string" || typeof body.approved !== "boolean") { json(response, 400, { error: "Invalid approval" }); return; }
      if (!chat.approvals.answer(body.id, body.approved)) { json(response, 409, { error: "Approval expired" }); return; }
    } else { json(response, 404, { error: "Not found" }); return; }
    json(response, 200, { ok: true });
  } catch (error) {
    console.error("request failed:", request.method, redactMcpText(error.message, config));
    json(response, error.status || 500, { error: redactMcpText(error.message, config) });
  }
});
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.listen(Number(process.env.PORT || 8099), "0.0.0.0", () => console.log("Pi HA: ingress UI listening"));
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, async () => {
  server.close();
  await Promise.allSettled([...chats.values()].map(async (promise) => {
    const chat = await promise; await chat.stop();
    if (chat.session) {
      await chat.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      chat.session.dispose();
    }
  }));
  process.exit(0);
});
