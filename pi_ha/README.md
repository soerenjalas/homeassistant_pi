# Pi Home Assistant

An experimental Home Assistant app (add-on) with an admin-only sidebar chat.

- Pi SDK with **OpenAI ChatGPT subscription** login and **gpt-6.1-sol**.
- Home Assistant MCP tools through Pi **codemode**. No agent shell or filesystem tools.
- Optional **web search** (Exa MCP) through codemode: search runs without approval, fetch tools need one. Queries leave the house.
- Local helper tools through codemode, no approval needed: `stats`, `convert`, `ha_time`, `make_table`, `make_csv` — exact computation and table/CSV blocks instead of model arithmetic.
- **Automatic memory** (opt-out via `memory_enabled`): per-user SQLite FTS5 store; the model saves facts, relevant notes are recalled into prompts automatically, and unused memories fade away.
- **Send pictures** to the agent (📎 or paste, max 4 per message): downscaled in the browser, validated server-side, vision models only.
- Reads run immediately; every other MCP tool call needs an explicit, single-use approval.
- Pending approvals trigger a Home Assistant notification (opt-out via `notify_enabled`) so you notice them on mobile.
- Mobile-friendly German UI, live text updates, Stop, and New Chat.
- Separate login, persisted conversation, and approval audit log for each allowlisted HA user.
- Uses Home Assistant Ingress. No public ports or separate web password.

See [DOCS.md](DOCS.md) for installation, permissions, and limitations. Nothing here is automatically deployed to Home Assistant.
