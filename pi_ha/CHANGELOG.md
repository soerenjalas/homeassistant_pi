# Changelog

## 0.1.23

- Richer approval cards: when a tool input references `entity_id`s, the card now shows each entity's friendly name and current state (e.g. *Wohnzimmer Lampe (light.wohnzimmer): aktuell off*) above the exact arguments. Read-only HA API lookups with a 30 s cache, best-effort — approvals never depend on them.

## 0.1.22

- Approval notifications via Home Assistant (`notify_enabled`, default on): when a write approval stays pending for ~20 seconds, Pi creates a persistent notification with the tool name, redacted arguments, and a deep link back into the panel, and dismisses it once the approval is answered, denied, stopped, or expires. Best-effort — HA API failures are logged and never block approvals. Uses the Supervisor token (`homeassistant_api: true`); per-user notification ids.

## 0.1.21

- Fix empty image previews: the CSP `img-src` directive did not allow `blob:` URLs, which blocked every blob-URL image load (the original paste failure and the empty preview frame). `img-src` now includes `blob:`, and the image pipeline no longer uses blob URLs at all — source loading reads via FileReader data URL and previews render from the same base64 data that is sent, removing the object-URL lifecycle entirely.

## 0.1.20

- Fix pasting iPhone screenshots from the clipboard: image loading now falls back from blob URLs to a FileReader data URL (iOS Safari frequently fails to decode clipboard files via blob URLs), accepts any `image/*` type including HEIC (Safari decodes it and the canvas converts to JPEG for transport), reads clipboard items as well as files, and includes type/size in error messages for easier diagnosis.

## 0.1.19

- Send pictures to the agent: 📎 attach button (camera/gallery on mobile) and clipboard paste in the composer, up to 4 images per message, with or without text. Images are downscaled client-side to max 1568px JPEG, validated server-side (mime allowlist, magic-byte sniffing, base64 and decoded-size caps), and passed to `session.prompt` — the SDK re-fits them to the model's limits. Images go to the selected LLM provider and persist in session files, but are never re-sent to the browser on polls; history shows a `[Bild]` marker.

## 0.1.18

- Mark the session-start memory digest header as automatic too: it now reads `## Household memory (automatic, may be irrelevant)`, matching the per-turn recall block, so injected memories are consistently labeled for the model.

## 0.1.17

- Add automatic per-user household memory (`memory_enabled`, default on): facts the model saves via the auto-allowed codemode tools `memory_save`/`memory_forget` persist in a per-user SQLite FTS5 database (`memory.sqlite`). Relevant memories are recalled automatically — a stable digest at session start plus a per-turn FTS5 search of each user message (injecting only when matches exist, keeping the prompt cache warm) — and reinforced on recall, while a 14-day half-life decay forgets memories that are never used. Writes are validated, deduplicated, capped, and redacted before persisting; recalled notes are injected under an explicit untrusted-data heading. The status line shows the memory count; disable with `memory_enabled: false`.

## 0.1.16

- Fix chart validation mismatch: the server now enforces the 4000-points-total limit the browser and this doc already promised (per-series caps alone allowed 8×2000 points, which then failed to render).
- Fix a double-initialization race: concurrent or post-timeout requests now share one in-flight session/Chat initialization instead of building a second session and ModelRuntime over the same directory and auth.json. New Chat waits for any in-flight init before disposing the old session.
- Render the chat incrementally: new messages append and the streaming draft updates in place instead of rebuilding all messages and charts on every poll — no more chart flicker and far less CPU on mobile. Full rebuilds happen only when the history window slides.

## 0.1.15

- Add five local codemode tools that never need approval (pure computation; no network, filesystem, or HA state access): `stats` (exact series statistics, optionally time above/below a threshold), `convert` (unit conversion incl. power↔energy over hours), `ha_time` (timezone-safe format/parse/duration), `make_table` and `make_csv` (validated table blocks; csv blocks render a browser-generated download plus a bounded preview). `stats`/`convert`/`ha_time` declare output schemas so scripts receive structured results, and the system prompt now directs the model to use these tools instead of mental arithmetic.

## 0.1.14

- Add optional web search through a second remote MCP server (`websearch_url`). Default is Exa's hosted server limited to `web_search_exa` (anonymous, rate-limited; append `&exaApiKey=...` for higher limits or more tools after `tools=`); empty disables. Search runs without approval by exact tool name; every other websearch tool such as `web_fetch_exa` requires approval even when annotated read-only. Queries leave the house; a key in the URL is password-masked and redacted. A failed web search server does not block chat. The status line shows the web backend and tool count.

## 0.1.13

- Upgrade Pi from 1.10.0 to 1.12.0. Upstream fixes include an OAuth sign-in being lost when exiting during a token refresh, auth checks (model list, status) no longer refreshing expired OAuth tokens, and a `semver` ReDoS (GHSA-rfgr-cjwv-66j6). The OpenAI subscription model catalog is unchanged; existing model choices keep working.

## 0.1.12

- Upgrade Pi from 1.5.0 to 1.10.0. The model picker now includes GPT-6.3 Astra and GPT-6.2 Sol; existing model choices are unchanged.
- Keep the latest approval buttons above the composer when following the conversation, without jumping down when reading older messages.

## 0.1.11

- Connect independently sampled series without hiding explicitly missing readings.
- Prefer real timestamps for history plots, improve mobile chart layout, and keep charts clear of the composer.

## 0.1.10

- Serve the missing chart module and load it on demand so plotting cannot block chat startup.
- Fix chart rendering and request error logging.

## 0.1.9

- Replace the charts stdio MCP subprocess with a codemode-exposed `make_chart` tool; no spawned server can block session setup anymore. Charts still render from `chart` blocks and need no approval.

## 0.1.8

- 20 s client-side API timeout, so the UI always shows an error instead of hanging on “Verbinde …”.
- 15 s server-side limit for per-user app initialization.

## 0.1.7

- 15 s timeout per MCP server and a hard init timeout with a visible German error, so an unreachable HA-MCP URL can no longer freeze the UI.
- Stage logging in the app log for session/MCP binding.

## 0.1.6

- Optional Mistral API key adds a Mistral model group beside the OpenAI subscription. Key is runtime-only, password-masked, never returned by the API, and redacted from displayed text.
- Model choices persist as provider/model per HA user and keep the current conversation.
- Surface connection errors in the UI status line and app log.

## 0.1.5

- Local `charts` MCP server (line, scatter, bar) with strict data validation; codemode can call it without approval.
- Chat renders validated `chart` Markdown blocks with vendored uPlot, including time and category axes and dark-mode colors.

## 0.1.4

- Move the model picker into the fixed composer toolbar, keeping it accessible while scrolling.
- Replace the header's New Chat button with a floating, labelled “+ Neu” control.

## 0.1.3

- OpenAI subscription model selector in the chat header; choices persist per HA user without clearing the conversation.
- Animated working indicator beside the composer, with a separate approval-wait state and reduced-motion support.

## 0.1.2

- Optional secret HA-MCP connection URL; empty keeps the original built-in MCP backend.
- Custom servers never receive the Supervisor token. No silent fallback or write replay.
- Show active backend, preserve write approvals, and redact connection secrets from displayed text.

## 0.1.1

- Render assistant replies as sanitized Markdown, including tables and code blocks.
- Enter sends a message; Shift+Enter inserts a newline. IME composition is preserved.

## 0.1.0

- Initial experimental ingress app using Pi SDK 1.5.0.
- OpenAI subscription device login, gpt-6.1-sol, HA MCP via codemode.
- Per-user history and enforced one-shot approvals for writes.
