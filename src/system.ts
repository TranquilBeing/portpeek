import { execFileSync } from "node:child_process";
import {
  parseLsofUnix,
  parseNetstatWindows,
  parseSsLinux,
  parseTasklistCsv,
} from "./parsers.js";
import type { PortEntry, PortSystemAdapter } from "./types.js";

function runSafe(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    return null;
  }
}

/**
 * Query the current operating system for listening sockets and process ownership.
 */
export function listSystemPorts(platform: NodeJS.Platform = process.platform): PortEntry[] {
  if (platform === "win32") {
    const netstat = runSafe("netstat", ["-ano"]);
    if (!netstat) return [];
    const tasklist = runSafe("tasklist", ["/FO", "CSV", "/NH"]);
    const pidMap = tasklist ? parseTasklistCsv(tasklist) : undefined;
    return parseNetstatWindows(netstat, pidMap);
  }

  if (platform === "darwin") {
    const lsof = runSafe("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"]);
    if (!lsof) return [];
    return parseLsofUnix(lsof);
  }

  const ss = runSafe("ss", ["-tulnp"]);
  if (ss) {
    return parseSsLinux(ss);
  }
  const lsofFallback = runSafe("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"]);
  return lsofFallback ? parseLsofUnix(lsofFallback) : [];
}

export const defaultSystemAdapter: PortSystemAdapter = {
  listPorts: () => listSystemPorts(),
};

/**
 * Render an aligned plaintext table for CLI output.
 */
export function formatPortTable(entries: PortEntry[]): string {
  if (entries.length === 0) {
    return "No matching listening ports found.";
  }

  const headers = ["PROTO", "PORT", "ADDRESS", "PID", "PROCESS", "STATE"];
  const rows = entries.map((e) => [
    e.protocol.toUpperCase(),
    String(e.port),
    e.address,
    e.pid !== null ? String(e.pid) : "-",
    e.processName ?? "-",
    e.state,
  ]);

  const widths = headers.map((h, col) =>
    Math.max(h.length, ...rows.map((r) => (r[col] ?? "").length))
  );

  const formatRow = (cols: string[]) =>
    cols.map((c, idx) => c.padEnd(widths[idx] ?? 0)).join("  ");

  const separator = widths.map((w) => "-".repeat(w)).join("  ");
  return [formatRow(headers), separator, ...rows.map(formatRow)].join("\n");
}
