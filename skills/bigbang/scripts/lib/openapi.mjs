// A large API specification as a short list of its operations.
import { parseYaml } from "./t0.mjs";

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];
const oneLine = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Lines describing an OpenAPI, Swagger or AsyncAPI file, or null when it isn't one. */
export function summarizeSpec(text, file) {
  let spec;
  try {
    spec = /\.json$/i.test(file) ? JSON.parse(text) : parseYaml(text, file);
  } catch { return null; }
  if (!spec || typeof spec !== "object" || !(spec.openapi || spec.swagger || spec.asyncapi)) return null;

  // Where each path starts, so it can be cited.
  const at = new Map();
  text.split(/\r?\n/).forEach((l, i) => {
    const m = l.match(/^\s*(?:"([^"]+)"|'([^']+)'|([^\s"'#][^:]*?))\s*:/);
    const key = m && (m[1] ?? m[2] ?? m[3]);
    if (key && !at.has(key)) at.set(key, i + 1);
  });
  const line = (key) => (at.has(key) ? `L${at.get(key)}` : "L1");

  const out = [];
  out.push(`${spec.openapi ? "OpenAPI " + spec.openapi : spec.swagger ? "Swagger " + spec.swagger : "AsyncAPI " + spec.asyncapi}: ${oneLine(spec.info?.title, 120)}, version ${oneLine(spec.info?.version, 40) || "not stated"}`);
  if (spec.info?.description) out.push(`${line("description")} description: ${oneLine(spec.info.description, 400)}`);
  const servers = Array.isArray(spec.servers) ? spec.servers.map((s) => s?.url) : Object.values(spec.servers ?? {}).map((s) => s?.url ?? s?.host);
  if (servers.length || spec.host) out.push(`${line("servers")} servers: ${[...servers, spec.host && `${spec.host}${spec.basePath ?? ""}`].filter(Boolean).join(", ")}`);
  const schemes = spec.components?.securitySchemes ?? spec.securityDefinitions ?? {};
  out.push(`security schemes: ${Object.entries(schemes).map(([k, v]) => `${k} (${[v?.type, v?.scheme, v?.in].filter(Boolean).join(" ")})`).join(", ") || "none defined"}`);
  if (spec.security) out.push(`security for every operation: ${oneLine(JSON.stringify(spec.security), 200)}`);

  let n = 0;
  for (const [p, item] of Object.entries(spec.paths ?? {})) {
    for (const m of METHODS) {
      const op = item?.[m];
      if (!op) continue;
      n++;
      const extra = [op.deprecated && "deprecated", op.security && !op.security.length && "no security", op.tags?.length && `tags: ${op.tags.join(", ")}`].filter(Boolean).join("; ");
      out.push(`${line(p)} ${m.toUpperCase()} ${p} ${oneLine(op.summary ?? op.operationId ?? op.description, 100)}${extra ? ` (${extra})` : ""}`.trimEnd());
    }
  }
  for (const [c, item] of Object.entries(spec.channels ?? {})) {
    n++;
    out.push(`${line(c)} channel ${c}: ${["publish", "subscribe"].filter((k) => item?.[k]).join(", ")} ${oneLine(item?.description, 100)}`.trimEnd());
  }
  const models = Object.keys(spec.components?.schemas ?? spec.definitions ?? {});
  if (models.length) out.push(`${line("schemas")} models (${models.length}): ${oneLine(models.join(", "), 1200)}`);
  return { lines: out, operations: n };
}
