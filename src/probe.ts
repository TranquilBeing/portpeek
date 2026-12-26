import net from "node:net";
import type { FreePortOptions, WaitPortOptions, WaitPortResult } from "./types.js";

export function assertValidPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${port}". Must be an integer between 1 and 65535.`);
  }
}

/**
 * Returns true if a TCP service is actively accepting connections on host:port.
 */
export function isPortListening(
  port: number,
  host = "127.0.0.1",
  timeoutMs = 350
): Promise<boolean> {
  assertValidPort(port);
  return new Promise((resolve) => {
    const socket = net.createConnection({ port, host });
    let settled = false;

    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

/**
 * Returns true if a new TCP server can successfully bind to host:port.
 */
export function isPortAvailable(port: number, host = "127.0.0.1"): Promise<boolean> {
  assertValidPort(port);
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();

    server.once("error", () => {
      resolve(false);
    });

    server.once("listening", () => {
      server.close(() => resolve(true));
    });

    server.listen({ port, host, exclusive: true });
  });
}

/**
 * Find `count` available local TCP ports starting from `startPort`.
 */
export async function findFreePorts(options: FreePortOptions = {}): Promise<number[]> {
  const startPort = options.startPort ?? 3000;
  const endPort = options.endPort ?? 65535;
  const count = options.count ?? 1;
  const host = options.host ?? "127.0.0.1";

  assertValidPort(startPort);
  assertValidPort(endPort);
  if (startPort > endPort) {
    throw new Error(`startPort (${startPort}) cannot be greater than endPort (${endPort})`);
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`count must be a positive integer (got ${count})`);
  }

  const found: number[] = [];
  for (let port = startPort; port <= endPort && found.length < count; port += 1) {
    const available = await isPortAvailable(port, host);
    if (available) {
      found.push(port);
    }
  }

  if (found.length < count) {
    throw new Error(
      `Could only find ${found.length} of ${count} free port(s) in range ${startPort}-${endPort}`
    );
  }

  return found;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait until a port starts listening ("open") or becomes bindable ("free").
 */
export async function waitForPort(
  port: number,
  options: WaitPortOptions = {}
): Promise<WaitPortResult> {
  assertValidPort(port);
  const host = options.host ?? "127.0.0.1";
  const until = options.until ?? "open";
  const timeoutMs = options.timeoutMs ?? 10_000;
  const intervalMs = options.intervalMs ?? 150;

  const startedAt = Date.now();
  let attempts = 0;

  while (true) {
    attempts += 1;
    const ready =
      until === "open"
        ? await isPortListening(port, host, Math.min(intervalMs * 2, 400))
        : await isPortAvailable(port, host);

    const elapsedMs = Date.now() - startedAt;
    if (ready) {
      return { port, host, until, ready: true, elapsedMs, attempts };
    }
    if (elapsedMs >= timeoutMs) {
      return { port, host, until, ready: false, elapsedMs, attempts };
    }

    await sleep(Math.min(intervalMs, Math.max(10, timeoutMs - elapsedMs)));
  }
}
