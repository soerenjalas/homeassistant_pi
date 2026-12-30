export function mcpConfig(options, env = process.env) {
  const custom = options.mcp_url ?? env.PI_HA_MCP_URL ?? "";
  if (typeof custom !== "string") throw new Error("mcp_url must be a URL or empty");
  if (custom.trim()) {
    let url;
    try { url = new URL(custom.trim()); } catch { throw new Error("Invalid MCP URL"); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
      throw new Error("MCP URL must use HTTP(S), without userinfo or a fragment");
    }
    // Secret-path servers authenticate through their URL, never through our Supervisor token.
    return { mcpUrl: url.href, mcpHeaders: {}, mcpBackend: "HA-MCP" };
  }
  const token = env.SUPERVISOR_TOKEN || env.PI_HA_TOKEN;
  if (!token) throw new Error("Home Assistant token is missing");
  return {
    mcpUrl: "http://supervisor/core/api/mcp",
    mcpHeaders: { Authorization: `Bearer ${token}` },
    mcpBackend: "HA integriert",
  };
}

export const DEFAULT_WEBSEARCH_URL = "https://mcp.exa.ai/mcp?tools=web_search_exa";

// HA core API access for add-on features beyond MCP (e.g. approval notifications).
// homeassistant_api: true provides the Supervisor token; the supervisor proxy maps
// /core/api/* to HA's /api/* (same base the built-in MCP URL uses).
export function haApiConfig(env = process.env) {
  return {
    token: env.SUPERVISOR_TOKEN || env.PI_HA_TOKEN || "",
    baseUrl: env.PI_HA_API_BASE || "http://supervisor/core/api",
  };
}

export function websearchConfig(options, env = process.env) {
  const custom = options.websearch_url ?? env.PI_HA_WEBSEARCH_URL ?? DEFAULT_WEBSEARCH_URL;
  if (typeof custom !== "string") throw new Error("websearch_url must be a URL or empty");
  if (!custom.trim()) return { websearchUrl: null };
  let url;
  try { url = new URL(custom.trim()); } catch { throw new Error("Invalid websearch URL"); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error("Websearch URL must use HTTP(S), without userinfo or a fragment");
  }
  return { websearchUrl: url.href };
}

export function parseModelRef(value) {
  if (typeof value !== "string") return null;
  const index = value.indexOf("/");
  if (index <= 0 || index === value.length - 1) return null;
  const provider = value.slice(0, index), model = value.slice(index + 1);
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(provider) || !/^[a-zA-Z0-9._:-]{1,100}$/.test(model)) return null;
  return { provider, model };
}

export function redactMcpText(text, config) {
  let result = String(text ?? "");
  const secrets = [config.mcpUrl, config.mcpHeaders?.Authorization, config.mistralApiKey, config.websearchUrl];
  if (config.mcpBackend === "HA-MCP") {
    const url = new URL(config.mcpUrl);
    if (url.pathname !== "/") secrets.push(url.pathname);
    if (url.search) secrets.push(url.search);
  }
  if (config.websearchUrl) {
    // A key may ride in the query (e.g. ?exaApiKey=...); redact the query and the key value,
    // but never plain parameters like tools=web_search_exa, so tool names stay readable.
    try {
      const url = new URL(config.websearchUrl);
      const sensitive = [...url.searchParams].filter(([key, value]) => /key|token|secret|auth/i.test(key) && value.length >= 4);
      if (sensitive.length) {
        if (url.search) secrets.push(url.search);
        for (const [, value] of sensitive) secrets.push(value);
      }
    } catch { /* invalid URL: the full string above is still redacted */ }
  }
  for (const secret of secrets) if (secret) result = result.replaceAll(secret, "[MCP credential redacted]");
  return result.replace(/private_[A-Za-z0-9_-]+/g, "[MCP secret redacted]");
}
