#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { filterPorts, parsePortRange } from "./parsers.js";
import {
  assertValidPort,
  findFreePorts,
  isPortAvailable,
  isPortListening,
  waitForPort,
} from "./probe.js";
import { defaultSystemAdapter, formatPortTable } from "./system.js";
import type { PortFilter, PortStatus, PortSystemAdapter, Protocol } from "./types.js";

const VERSION = "1.0.0";

export interface CliIO {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  adapter?: PortSystemAdapter;
}

const defaultIO: CliIO = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  adapter: defaultSystemAdapter,
};

function printHelp(io: CliIO): void {
  io.stdout(`portpeek v${VERSION} — Inspect local ports, map processes, find free ports, and wait for services

Usage:
  portpeek list [options]         List active listening ports (alias: ls)
  portpeek who <port>             Show process ownership for a specific port
  portpeek check <port...>        Check whether one or more ports are free or in use
  portpeek free [startPort]       Find the next available local TCP port(s)
  portpeek wait <port>            Wait until a port becomes open (or free)

List options:
  --port <n[,m]>      Filter by specific port number(s)
  --range <a-b>       Filter by inclusive port range (e.g. 3000-4000)
  --process <name>    Filter by process name substring
  --protocol <p>      Filter by protocol: tcp or udp
  --all               Include non-listening socket states
  --json              Emit machine-readable JSON

Check options:
  --host <addr>       Host to probe (default: 127.0.0.1)
  --expect <state>    Exit 0 when all ports are "free" (default) or "open"
  --json              Emit machine-readable JSON

Free options:
  --count <n>         Number of free ports to return (default: 1)
  --host <addr>       Host to bind test against (default: 127.0.0.1)
  --json              Emit machine-readable JSON

Wait options:
  --until <state>     Wait until "open" (default) or "free"
  --host <addr>       Host to probe (default: 127.0.0.1)
  --timeout <ms>      Maximum wait duration in ms (default: 10000)
  --interval <ms>     Poll interval in ms (default: 150)
  --json              Emit machine-readable JSON

Global options:
  -h, --help          Show this help text
  -v, --version       Print version`);
}

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  "port",
  "range",
  "process",
  "protocol",
  "host",
  "expect",
  "count",
  "until",
  "timeout",
  "interval",
]);

function parseArgv(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? "";
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const name = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("-") && VALUE_FLAGS.has(name)) {
          flags[name] = next;
          i += 1;
        } else {
          flags[name] = true;
        }
      }
    } else if (token === "-h") {
      flags["help"] = true;
    } else if (token === "-v") {
      flags["version"] = true;
    } else {
      positionals.push(token);
    }
  }

  return { positionals, flags };
}

function parseNumberFlag(raw: string | boolean | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) {
    throw new Error(`Invalid --${name} value "${String(raw)}". Expected a non-negative integer.`);
  }
  return Number(raw);
}

function handleList(flags: Record<string, string | boolean>, io: CliIO): number {
  const adapter = io.adapter ?? defaultSystemAdapter;
  const filter: PortFilter = {
    listeningOnly: flags["all"] !== true,
  };

  if (typeof flags["port"] === "string") {
    const ports = flags["port"]
      .split(",")
      .map((p) => Number(p.trim()));
    for (const p of ports) assertValidPort(p);
    filter.ports = ports;
  }

  if (typeof flags["range"] === "string") {
    const { minPort, maxPort } = parsePortRange(flags["range"]);
    filter.minPort = minPort;
    filter.maxPort = maxPort;
  }

  if (typeof flags["process"] === "string") {
    filter.process = flags["process"];
  }

  if (typeof flags["protocol"] === "string") {
    const proto = flags["protocol"].toLowerCase();
    if (proto !== "tcp" && proto !== "udp") {
      throw new Error(`Invalid --protocol "${proto}". Use "tcp" or "udp".`);
    }
    filter.protocol = proto as Protocol;
  }

  const entries = filterPorts(adapter.listPorts(), filter);

  if (flags["json"] === true) {
    io.stdout(JSON.stringify(entries, null, 2));
  } else {
    io.stdout(formatPortTable(entries));
  }
  return 0;
}

function handleWho(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIO
): number {
  const portArg = positionals[0];
  if (!portArg) {
    io.stderr("Error: usage: portpeek who <port>");
    return 2;
  }
  const port = Number(portArg);
  assertValidPort(port);

  const adapter = io.adapter ?? defaultSystemAdapter;
  const matches = filterPorts(adapter.listPorts(), { ports: [port], listeningOnly: true });

  if (flags["json"] === true) {
    io.stdout(JSON.stringify(matches, null, 2));
    return matches.length > 0 ? 0 : 1;
  }

  if (matches.length === 0) {
    io.stdout(`Port ${port} has no active listening process.`);
    return 1;
  }

  io.stdout(formatPortTable(matches));
  return 0;
}

async function handleCheck(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIO
): Promise<number> {
  if (positionals.length === 0) {
    io.stderr("Error: usage: portpeek check <port...>");
    return 2;
  }

  const host = typeof flags["host"] === "string" ? flags["host"] : "127.0.0.1";
  const expect = typeof flags["expect"] === "string" ? flags["expect"] : "free";
  if (expect !== "free" && expect !== "open") {
    throw new Error(`Invalid --expect "${expect}". Use "free" or "open".`);
  }

  const ports = positionals.map((p) => {
    const n = Number(p);
    assertValidPort(n);
    return n;
  });

  const adapter = io.adapter ?? defaultSystemAdapter;
  const systemPorts = filterPorts(adapter.listPorts(), { ports, listeningOnly: true });
  const ownerByPort = new Map(systemPorts.map((entry) => [entry.port, entry]));

  const results: PortStatus[] = [];
  for (const port of ports) {
    const [listening, available] = await Promise.all([
      isPortListening(port, host),
      isPortAvailable(port, host),
    ]);
    results.push({
      port,
      host,
      listening,
      available,
      owner: ownerByPort.get(port),
    });
  }

  const passed =
    expect === "free"
      ? results.every((r) => r.available && !r.listening)
      : results.every((r) => r.listening);

  if (flags["json"] === true) {
    io.stdout(JSON.stringify({ expect, passed, results }, null, 2));
    return passed ? 0 : 1;
  }

  for (const r of results) {
    const status = r.listening || !r.available ? "IN USE" : "FREE  ";
    const ownerInfo =
      r.owner && (r.owner.processName || r.owner.pid !== null)
        ? ` (${r.owner.processName ?? "unknown"} pid=${r.owner.pid ?? "?"})`
        : "";
    io.stdout(`${status}  ${r.host}:${r.port}${ownerInfo}`);
  }

  return passed ? 0 : 1;
}

async function handleFree(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIO
): Promise<number> {
  const startPort = positionals[0] ? Number(positionals[0]) : 3000;
  const count = parseNumberFlag(flags["count"], 1, "count");
  const host = typeof flags["host"] === "string" ? flags["host"] : "127.0.0.1";

  const ports = await findFreePorts({ startPort, count, host });

  if (flags["json"] === true) {
    io.stdout(JSON.stringify({ host, ports }, null, 2));
  } else {
    io.stdout(ports.join("\n"));
  }
  return 0;
}

async function handleWait(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIO
): Promise<number> {
  const portArg = positionals[0];
  if (!portArg) {
    io.stderr("Error: usage: portpeek wait <port>");
    return 2;
  }

  const port = Number(portArg);
  const host = typeof flags["host"] === "string" ? flags["host"] : "127.0.0.1";
  const until = typeof flags["until"] === "string" ? flags["until"] : "open";
  if (until !== "open" && until !== "free") {
    throw new Error(`Invalid --until "${until}". Use "open" or "free".`);
  }

  const timeoutMs = parseNumberFlag(flags["timeout"], 10_000, "timeout");
  const intervalMs = parseNumberFlag(flags["interval"], 150, "interval");

  const result = await waitForPort(port, { host, until, timeoutMs, intervalMs });

  if (flags["json"] === true) {
    io.stdout(JSON.stringify(result, null, 2));
  } else if (result.ready) {
    io.stdout(
      `READY ${host}:${port} became ${until} in ${result.elapsedMs}ms (${result.attempts} check(s)).`
    );
  } else {
    io.stderr(
      `TIMEOUT ${host}:${port} did not become ${until} within ${timeoutMs}ms (${result.attempts} check(s)).`
    );
  }

  return result.ready ? 0 : 1;
}

export async function runCli(argv: string[], io: CliIO = defaultIO): Promise<number> {
  const { positionals, flags } = parseArgv(argv);

  if (flags["version"] === true) {
    io.stdout(VERSION);
    return 0;
  }

  const command = positionals[0];
  if (!command || flags["help"] === true) {
    printHelp(io);
    return 0;
  }

  try {
    switch (command) {
      case "list":
      case "ls":
        return handleList(flags, io);
      case "who":
        return handleWho(positionals.slice(1), flags, io);
      case "check":
        return await handleCheck(positionals.slice(1), flags, io);
      case "free":
        return await handleFree(positionals.slice(1), flags, io);
      case "wait":
        return await handleWait(positionals.slice(1), flags, io);
      default:
        io.stderr(`Error: unknown command "${command}". Run "portpeek --help" for usage.`);
        return 2;
    }
  } catch (err) {
    io.stderr(`Error: ${(err as Error).message}`);
    return 2;
  }
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
}

if (isExecutedDirectly()) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
