import type { PortEntry, PortFilter, Protocol } from "./types.js";

/**
 * Extract host and numeric port from endpoints like:
 * - `127.0.0.1:3000`
 * - `0.0.0.0:80`
 * - `*:5173`
 * - `[::1]:8080`
 * - `[::]:443`
 * - `:::3000`
 */
export function extractHostAndPort(endpoint: string): { address: string; port: number } | null {
  const trimmed = endpoint.trim();
  if (trimmed === "" || trimmed === "*:*") return null;

  if (trimmed.startsWith("[")) {
    const closeBracket = trimmed.indexOf("]");
    if (closeBracket === -1) return null;
    const address = trimmed.slice(1, closeBracket);
    const portPart = trimmed.slice(closeBracket + 2);
    const port = Number(portPart);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { address, port };
  }

  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon === -1) return null;
  const address = trimmed.slice(0, lastColon) || "*";
  const portPart = trimmed.slice(lastColon + 1);
  const port = Number(portPart);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { address, port };
}

/**
 * Parse Windows `tasklist /FO CSV /NH` output into a PID -> process name map.
 */
export function parseTasklistCsv(csv: string): Map<number, string> {
  const map = new Map<number, string>();
  const lines = csv.replace(/\r\n/g, "\n").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^"([^"]+)","(\d+)"/);
    if (match?.[1] && match[2]) {
      map.set(Number(match[2]), match[1]);
    }
  }
  return map;
}

/**
 * Parse Windows `netstat -ano` output with optional `tasklist` process name map.
 */
export function parseNetstatWindows(
  netstatOutput: string,
  pidNames?: Map<number, string>
): PortEntry[] {
  const entries: PortEntry[] = [];
  const lines = netstatOutput.replace(/\r\n/g, "\n").split("\n");

  for (const rawLine of lines) {
    const parts = rawLine.trim().split(/\s+/);
    const protoToken = parts[0]?.toLowerCase();
    if (protoToken !== "tcp" && protoToken !== "udp") continue;

    const protocol: Protocol = protoToken;
    const localEndpoint = parts[1];
    if (!localEndpoint) continue;

    const parsed = extractHostAndPort(localEndpoint);
    if (!parsed) continue;

    let state = "UNCONN";
    let pidToken: string | undefined;

    if (protocol === "tcp") {
      state = (parts[3] ?? "UNKNOWN").toUpperCase();
      pidToken = parts[4];
    } else {
      state = "LISTEN";
      pidToken = parts[3];
    }

    const pidNum = pidToken && /^\d+$/.test(pidToken) ? Number(pidToken) : null;
    const processName = pidNum !== null && pidNames ? (pidNames.get(pidNum) ?? null) : null;

    entries.push({
      protocol,
      address: parsed.address,
      port: parsed.port,
      state,
      pid: pidNum,
      processName,
    });
  }

  return entries;
}

/**
 * Parse macOS / Linux `lsof -nP -iTCP -sTCP:LISTEN` (or `-i`) output.
 */
export function parseLsofUnix(output: string): PortEntry[] {
  const entries: PortEntry[] = [];
  const lines = output.replace(/\r\n/g, "\n").split("\n");

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("COMMAND")) continue;

    const parts = trimmed.split(/\s+/);
    if (parts.length < 9) continue;

    const processName = (parts[0] ?? "").replace(/\\x20/g, " ") || null;
    const pidRaw = parts[1] ?? "";
    const pid = /^\d+$/.test(pidRaw) ? Number(pidRaw) : null;

    const protoIdx = parts.findIndex((p) => p === "TCP" || p === "UDP");
    if (protoIdx === -1) continue;

    const protocol: Protocol = parts[protoIdx] === "UDP" ? "udp" : "tcp";
    const nameField = parts[protoIdx + 1] ?? "";
    const stateField = parts[protoIdx + 2] ?? "";

    // Ignore active remote arrows like "127.0.0.1:50123->127.0.0.1:3000" unless listening
    const localEndpoint = nameField.includes("->")
      ? (nameField.split("->")[0] ?? "")
      : nameField;
    const parsed = extractHostAndPort(localEndpoint);
    if (!parsed) continue;

    const cleanedState = stateField.replace(/^\(|\)$/g, "").toUpperCase();
    const state = cleanedState || (protocol === "udp" ? "LISTEN" : "UNKNOWN");

    entries.push({
      protocol,
      address: parsed.address,
      port: parsed.port,
      state,
      pid,
      processName,
    });
  }

  return entries;
}

/**
 * Parse Linux `ss -tulnp` output.
 */
export function parseSsLinux(output: string): PortEntry[] {
  const entries: PortEntry[] = [];
  const lines = output.replace(/\r\n/g, "\n").split("\n");

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("Netid")) continue;

    const parts = trimmed.split(/\s+/);
    if (parts.length < 5) continue;

    const netid = (parts[0] ?? "").toLowerCase();
    const protocol: Protocol | null = netid.startsWith("tcp")
      ? "tcp"
      : netid.startsWith("udp")
        ? "udp"
        : null;
    if (!protocol) continue;

    const state = (parts[1] ?? "UNKNOWN").toUpperCase();
    const localEndpoint = parts[4] ?? "";
    const parsed = extractHostAndPort(localEndpoint);
    if (!parsed) continue;

    const trailing = parts.slice(6).join(" ");
    const procMatch = trailing.match(/"([^"]+)",pid=(\d+)/);
    const processName = procMatch?.[1] ?? null;
    const pid = procMatch?.[2] ? Number(procMatch[2]) : null;

    entries.push({
      protocol,
      address: parsed.address,
      port: parsed.port,
      state,
      pid,
      processName,
    });
  }

  return entries;
}

export function isListeningState(entry: PortEntry): boolean {
  const s = entry.state.toUpperCase();
  if (entry.protocol === "udp") {
    return s === "LISTEN" || s === "UNCONN";
  }
  return s === "LISTEN" || s === "LISTENING";
}

/**
 * Filter, deduplicate, and sort port entries by port ascending.
 */
export function filterPorts(entries: PortEntry[], filter: PortFilter = {}): PortEntry[] {
  const portSet = filter.ports ? new Set(filter.ports) : null;
  const procNeedle = filter.process?.toLowerCase();
  const seen = new Set<string>();
  const result: PortEntry[] = [];

  for (const entry of entries) {
    if (filter.listeningOnly !== false && !isListeningState(entry)) continue;
    if (filter.protocol && entry.protocol !== filter.protocol) continue;
    if (portSet && !portSet.has(entry.port)) continue;
    if (filter.minPort !== undefined && entry.port < filter.minPort) continue;
    if (filter.maxPort !== undefined && entry.port > filter.maxPort) continue;
    if (procNeedle) {
      const name = (entry.processName ?? "").toLowerCase();
      if (!name.includes(procNeedle)) continue;
    }

    const dedupeKey = `${entry.protocol}|${entry.address}|${entry.port}|${entry.pid ?? ""}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(entry);
  }

  return result.sort((a, b) => a.port - b.port || a.protocol.localeCompare(b.protocol));
}

export function parsePortRange(rangeText: string): { minPort: number; maxPort: number } {
  const match = rangeText.trim().match(/^(\d+)-(\d+)$/);
  if (!match?.[1] || !match[2]) {
    throw new Error(`Invalid port range "${rangeText}". Expected format: START-END (e.g. 3000-4000)`);
  }
  const minPort = Number(match[1]);
  const maxPort = Number(match[2]);
  if (minPort < 1 || maxPort > 65535 || minPort > maxPort) {
    throw new Error(`Port range "${rangeText}" must be within 1-65535 with start <= end`);
  }
  return { minPort, maxPort };
}
