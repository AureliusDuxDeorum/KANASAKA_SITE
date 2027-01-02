/**
 * The plugins a cloud task can run (KS_C1 docs/superpowers/plans/2026-12-26-ks-cloud-platform.md, Phase 9): KS_C's catalog entries that
 * run anywhere and come from npm (KS_C1 src/lib/plugins/catalog.ts; KS_C's tests check the two agree). Each has an exact version, its
 * key names, and the https hosts its key may go to: KS_Cloud's plugin hook puts a key in only on its way to one of those.
 */
export const CLOUD_PLUGINS = [
  { id: "context7", pkg: "@upstash/context7-mcp", version: "4.9.2", args: [], env: ["CONTEXT7_API_KEY"], hosts: ["context7.com", "mcp.context7.com"] },
  { id: "memory", pkg: "@modelcontextprotocol/server-memory", version: "2.2.2", args: [], env: [], hosts: [] },
  { id: "sequential-thinking", pkg: "@modelcontextprotocol/server-sequential-thinking", version: "2.2.0", args: [], env: [], hosts: [] },
  { id: "figma", pkg: "figma-developer-mcp", version: "0.13.2", args: ["--stdio"], env: ["FIGMA_API_KEY"], hosts: ["api.figma.com"] },
  { id: "supabase", pkg: "@supabase/mcp-server-supabase", version: "0.21.0", args: [], env: ["SUPABASE_ACCESS_TOKEN"], hosts: ["api.supabase.com"] },
  { id: "contentful", pkg: "@contentful/mcp-server", version: "1.24.9", args: [], env: ["CONTENTFUL_MANAGEMENT_ACCESS_TOKEN"], hosts: ["api.contentful.com"] },
  { id: "sentry", pkg: "@sentry/mcp-server", version: "0.51.0", args: [], env: ["SENTRY_ACCESS_TOKEN"], hosts: ["sentry.io", "us.sentry.io", "de.sentry.io"] },
  { id: "notion", pkg: "@notionhq/notion-mcp-server", version: "2.6.1", args: [], env: ["NOTION_TOKEN"], hosts: ["api.notion.com"] },
  { id: "hubspot", pkg: "@hubspot/mcp-server", version: "0.4.0", args: [], env: ["PRIVATE_APP_ACCESS_TOKEN"], hosts: ["api.hubapi.com"] },
  { id: "shopify", pkg: "@shopify/dev-mcp", version: "1.19.1", args: [], env: [], hosts: ["shopify.dev"] },
  { id: "firecrawl", pkg: "firecrawl-mcp", version: "3.42.0", args: [], env: ["FIRECRAWL_API_KEY"], hosts: ["api.firecrawl.dev"] },
  { id: "tavily", pkg: "tavily-mcp", version: "0.2.22", args: [], env: ["TAVILY_API_KEY"], hosts: ["api.tavily.com"] },
  { id: "exa", pkg: "exa-mcp-server", version: "3.5.1", args: [], env: ["EXA_API_KEY"], hosts: ["api.exa.ai"] },
  { id: "mapbox", pkg: "@mapbox/mcp-server", version: "0.18.1", args: [], env: ["MAPBOX_ACCESS_TOKEN"], hosts: ["api.mapbox.com"] },
];

/** What a plugin's key is in the container: this placeholder, which the plugin hook replaces on its way to the plugin's own hosts. */
export const pluginPlaceholder = (plugin, name) => `ksc-plugin-${plugin}-${name}`;

/** The cloud plugins a person has turned on (their account's set), for a task they start. */
export const cloudPluginsFor = (set) => CLOUD_PLUGINS.filter((p) => set.some((s) => s.id === p.id && s.enabled));

/** A request on its way out with the plugin's keys in place of their placeholders: in the headers, the address and a text body. */
export function withPluginKeys({ headers, url, body }, plugin, keys) {
  const swap = (text) => keys.reduce((t, k) => t.split(pluginPlaceholder(plugin, k.name)).join(k.value), text);
  const out = new Headers();
  for (const [k, v] of headers) out.set(k, swap(v));
  return { headers: out, url: swap(url), body: typeof body === "string" ? swap(body) : body };
}
