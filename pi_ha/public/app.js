import { marked } from "./vendor/marked.js";
import DOMPurify from "./vendor/purify.js";
import { createMarkdownRenderer } from "./markdown.js";
import { createMessageList } from "./message-list.js";

const renderMarkdown = createMarkdownRenderer(marked, DOMPurify);
const $ = (id) => document.getElementById(id);
let approvalsKey = "", sending = false, modelsLoaded = false, selectingModel = false;
let attachments = [];
const MAX_ATTACHMENTS = 4, MAX_IMAGE_DIM = 1568, MAX_IMAGE_B64 = 3_400_000;
async function api(path, body) {
  const response = await fetch(`api/${path}`, {
    cache: "no-store", signal: AbortSignal.timeout(20000), ...(body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json", "X-Pi-Request": "1" }, body: JSON.stringify(body),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}
async function action(path, body = {}) {
  try { await api(path, body); await update(); }
  catch (error) { $("error").textContent = error.message; }
}
function nearBottom() {
  return window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 150;
}
function scrollToBottom() {
  window.scrollTo(0, document.documentElement.scrollHeight);
}
function message(role, text) {
  const article = document.createElement("article"); article.className = role;
  const label = document.createElement("small"); label.textContent = role === "user" ? "Du" : "Pi";
  const content = document.createElement("div");
  if (role === "assistant") {
    content.className = "markdown";
    content.append(renderMarkdown(text));
    for (const code of [...content.querySelectorAll("pre > code.language-chart, pre > code.language-table, pre > code.language-csv")]) {
      const host = document.createElement("div");
      code.parentElement.replaceWith(host);
      const lang = code.className.replace("language-", "");
      const load = lang === "chart"
        ? import("./charts.js").then((m) => m.renderChart)
        : import("./tables.js").then((m) => (lang === "csv" ? m.renderCsv : m.renderTable));
      void load.then((render) => {
        if (!host.isConnected) return;
        const follow = nearBottom();
        render(host, code.textContent);
        if (follow) scrollToBottom();
      }).catch(() => { host.textContent = lang === "chart" ? "Diagramm konnte nicht geladen werden." : "Tabelle konnte nicht geladen werden."; });
    }
  } else content.textContent = text;
  article.append(label, content); return article;
}
const messageList = createMessageList($("messages"), message, "Frag mich nach dem Zustand deines Zuhauses, Verläufen oder Gerätesteuerung. Änderungen werden dir vor der Ausführung zur Bestätigung gezeigt.");

// Read via FileReader data URL only: iOS Safari frequently fails to decode clipboard files via
// blob URLs, and data URLs also keep the preview independent of blob-URL lifecycle/CSP quirks.
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(
        `Bild konnte nicht geladen werden (${file.type || "unbekannter Typ"}, ${Math.max(1, Math.round(file.size / 1024))} KB)`,
      ));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error("Bild konnte nicht gelesen werden"));
    reader.readAsDataURL(file);
  });
}
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Bild konnte nicht gelesen werden"));
    reader.readAsDataURL(blob);
  });
}
// Downscale to a transport-friendly JPEG; the SDK re-fits to the model's exact limits server-side.
async function downscaleImage(file) {
  const img = await loadImage(file);
  let maxDim = MAX_IMAGE_DIM, quality = 0.85;
  for (let attempt = 0; attempt < 4; attempt++) {
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); // flatten transparency for JPEG
    ctx.drawImage(img, 0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("Bild konnte nicht verarbeitet werden");
    const data = await blobToBase64(blob);
    if (data.length <= MAX_IMAGE_B64) {
      return { data, mimeType: "image/jpeg", name: file.name };
    }
    maxDim = Math.round(maxDim * 0.7);
    quality = Math.max(0.4, quality - 0.15);
  }
  throw new Error("Bild ist auch nach Verkleinerung zu groß");
}
function renderAttachments() {
  const box = $("attachments");
  box.hidden = attachments.length === 0;
  box.replaceChildren(...attachments.map((a, i) => {
    const item = document.createElement("span"); item.className = "attachment";
    const img = document.createElement("img");
    img.src = `data:${a.mimeType};base64,${a.data}`;
    img.alt = a.name;
    const remove = document.createElement("button");
    remove.type = "button"; remove.textContent = "×";
    remove.setAttribute("aria-label", `Bild ${a.name} entfernen`);
    remove.onclick = () => { attachments.splice(i, 1); renderAttachments(); };
    item.append(img, remove);
    return item;
  }));
}
function clearAttachments() {
  attachments = [];
  renderAttachments();
}
async function addFiles(files) {
  const room = MAX_ATTACHMENTS - attachments.length;
  if (room <= 0) { $("error").textContent = `Maximal ${MAX_ATTACHMENTS} Bilder pro Nachricht`; return; }
  for (const file of files.slice(0, room)) {
    // Accept any image type (incl. HEIC from iPhones and untyped clipboard files): the browser
    // decodes what it can and the canvas always converts to JPEG for transport.
    if (file.type && !file.type.startsWith("image/")) {
      $("error").textContent = `${file.name || "Datei"}: keine Bilddatei (${file.type})`;
      continue;
    }
    try {
      attachments.push(await downscaleImage(file));
      $("error").textContent = "";
    } catch (error) { $("error").textContent = `${file.name || "Bild"}: ${error.message}`; }
  }
  renderAttachments();
}
$("attach").onclick = () => $("file-input").click();
$("file-input").onchange = (event) => { void addFiles([...event.target.files]); event.target.value = ""; };
document.addEventListener("paste", (event) => {
  const data = event.clipboardData;
  if (!data) return;
  const files = [...(data.files ?? [])];
  for (const item of data.items ?? []) {
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (file && !files.includes(file)) files.push(file);
    }
  }
  const images = files.filter((f) => !f.type || f.type.startsWith("image/"));
  if (images.length) { event.preventDefault(); void addFiles(images); }
});
async function update() {
  const state = await api("status");
  const follow = nearBottom();
  $("status").textContent = `${state.model} · ${state.busy ? "Arbeitet …" : state.authenticated ? "Bereit" : "Nicht angemeldet"} · ${state.mcpBackend} · ${state.mcpTools} Werkzeuge · ${state.webSearch ? `Web: ${state.webSearch.backend} (${state.webSearch.tools})` : "Web: aus"} · ${state.memoryCount === null || state.memoryCount === undefined ? "Notizen: aus" : `Notizen: ${state.memoryCount}`}`;
  if (!modelsLoaded) {
    const catalog = await api("models");
    $("model").replaceChildren(...catalog.groups.flatMap((group) => {
      const optgroup = document.createElement("optgroup"); optgroup.label = group.label;
      optgroup.append(...group.models.map((model) => {
        const option = document.createElement("option"); option.value = `${group.provider}/${model.id}`; option.textContent = model.name; return option;
      }));
      return [optgroup];
    }));
    modelsLoaded = true;
  }
  if (!selectingModel) $("model").value = state.model;
  $("model").disabled = state.busy || state.login.active || !state.authenticated || sending || selectingModel;
  $("working").hidden = !state.busy && !sending && !selectingModel;
  $("working").classList.toggle("waiting", state.approvals.length > 0);
  $("working-label").textContent = state.approvals.length ? "Wartet auf deine Bestätigung" : selectingModel ? "Modell wird gewechselt …" : "Pi arbeitet …";
  $("login").hidden = state.authenticated;
  $("signin").disabled = state.login.active;
  $("login-info").textContent = state.login.error || (state.login.active ? "Code bei OpenAI eingeben. Falls nötig, Gerätecode-Anmeldung in den ChatGPT-Sicherheitseinstellungen erlauben." : "");
  $("login-url").hidden = !state.login.url;
  if (state.login.url) $("login-url").href = state.login.url;
  $("login-code").textContent = state.login.code || "";
  $("send").disabled = state.busy || !state.authenticated || sending || selectingModel;
  $("attach").disabled = state.busy || !state.authenticated || sending || selectingModel;
  $("new").disabled = state.busy || !state.authenticated || state.login.active;
  $("stop").hidden = !state.busy && !state.login.active;
  $("error").textContent = state.error || "";
  $("activity").textContent = state.activity ? `Werkzeug: ${state.activity.replace(/^mcp__[a-z0-9_]+__/, "")}` : "";
  const listChanged = messageList.sync(state.messages, state.draft);
  const nextApprovals = JSON.stringify(state.approvals);
  const contentChanged = listChanged || nextApprovals !== approvalsKey;
  if (nextApprovals !== approvalsKey) {
    $("approvals").replaceChildren();
    for (const pending of state.approvals) {
      const card = document.createElement("article"); card.className = "approval";
      const title = document.createElement("strong"); title.textContent = "Aktion bestätigen";
      const name = document.createElement("p"); name.textContent = pending.tool.replace(/^mcp__[a-z0-9_]+__/, "");
      card.append(title, name);
      if (pending.context?.entities?.length) {
        const ctx = document.createElement("div"); ctx.className = "approval-context";
        for (const e of pending.context.entities) {
          const line = document.createElement("p");
          line.textContent = `${e.friendly_name || e.entity_id} (${e.entity_id}): aktuell ${e.state}${e.unit ? ` ${e.unit}` : ""}`;
          ctx.append(line);
        }
        card.append(ctx);
      }
      const args = document.createElement("pre"); args.textContent = JSON.stringify(pending.input, null, 2);
      const yes = document.createElement("button"); yes.textContent = "Einmal erlauben";
      const no = document.createElement("button"); no.textContent = "Ablehnen";
      const decide = (approved) => { yes.disabled = true; no.disabled = true; return action("approval", { id: pending.id, approved }); };
      yes.onclick = () => decide(true); no.onclick = () => decide(false);
      card.append(args, yes, no); $("approvals").append(card);
    }
    approvalsKey = nextApprovals;
  }
  if (follow && contentChanged) scrollToBottom();
}
$("composer").onsubmit = async (event) => {
  event.preventDefault(); if (sending) return;
  const text = $("prompt").value.trim();
  if (!text && !attachments.length) return;
  sending = true; $("send").disabled = true; $("attach").disabled = true;
  try {
    await api("prompt", { message: text, images: attachments.map((a) => ({ data: a.data, mimeType: a.mimeType })) });
    $("prompt").value = "";
    clearAttachments();
  }
  catch (error) { $("error").textContent = error.message; }
  finally { sending = false; }
};
$("model").addEventListener("change", async () => {
  selectingModel = true; $("model").disabled = true; $("send").disabled = true;
  try { await api("model", { model: $("model").value }); }
  catch (error) { $("error").textContent = error.message; }
  finally { selectingModel = false; }
  await update();
});
$("prompt").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    if (!$("send").disabled) $("composer").requestSubmit();
  }
});
$("new").onclick = () => { if (confirm("Neuen Chat starten? Der bisherige Chat bleibt auf dem Server gespeichert.")) action("new"); };
$("signin").onclick = () => action("login");
$("stop").onclick = () => action("stop");
async function poll() {
  try { await update(); }
  catch (error) {
    $("error").textContent = error.message;
    if (!$("status").textContent.includes("·")) $("status").textContent = "Verbindungsfehler – siehe Meldung unten";
  }
  setTimeout(poll, document.hidden ? 5000 : 800);
}
const footer = document.querySelector("footer");
new ResizeObserver(() => {
  const follow = nearBottom();
  document.documentElement.style.setProperty("--composer-height", `${footer.offsetHeight}px`);
  if (follow) scrollToBottom();
}).observe(footer);
poll();
