/**
 * Build ComfyUI HTTP and WebSocket URLs from a configured base.
 * HTTP uses the canonical /api/* routes. The websocket stays at <root>/ws.
 * A trailing /api on the configured URL is the API prefix, not a proxy subpath.
 */

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

function stripApiSuffix(pathname: string): string {
  const path = stripTrailingSlashes(pathname);
  if (path === "/api") return "";
  if (path.endsWith("/api")) return path.slice(0, -"/api".length);
  return path;
}

function rootFromParsed(parsed: URL): string {
  parsed.pathname = stripApiSuffix(parsed.pathname) || "/";
  parsed.search = "";
  parsed.hash = "";
  return stripTrailingSlashes(parsed.toString());
}

/** Server root: trailing slashes removed, and one trailing /api path segment stripped. */
export function comfyServerRoot(base: string): string {
  const trimmed = stripTrailingSlashes(base.trim());
  try {
    return rootFromParsed(new URL(trimmed));
  } catch {
    return trimmed.endsWith("/api") ? stripTrailingSlashes(trimmed.slice(0, -"/api".length)) || trimmed : trimmed;
  }
}

function httpRoute(route: string): string {
  const path = route.startsWith("/") ? route : `/${route}`;
  if (path === "/api") return "/";
  if (path.startsWith("/api/")) return path.slice("/api".length);
  return path;
}

/** Canonical ComfyUI HTTP URL, such as `<root>/api/prompt`. */
export function comfyHttpUrl(base: string, route: string): string {
  const path = httpRoute(route);
  return `${comfyServerRoot(base)}/api${path === "/" ? "" : path}`;
}

/** Unprefixed websocket URL. `http` becomes `ws`, `https` becomes `wss`. */
export function comfyWsUrl(base: string, clientId?: string): string {
  const parsed = new URL(comfyServerRoot(base));
  if (parsed.protocol === "https:" || parsed.protocol === "wss:") parsed.protocol = "wss:";
  else parsed.protocol = "ws:";
  const prefix = stripTrailingSlashes(parsed.pathname);
  parsed.pathname = `${prefix}/ws`;
  parsed.search = "";
  parsed.hash = "";
  if (clientId) parsed.searchParams.set("clientId", clientId);
  return parsed.toString();
}

/** Path and query for the ComfyUI websocket upgrade, such as `/comfy/ws?clientId=...`. */
export function comfyWsRequestPath(base: string, clientId: string): string {
  const parsed = new URL(comfyWsUrl(base, clientId));
  return `${parsed.pathname}${parsed.search}`;
}
