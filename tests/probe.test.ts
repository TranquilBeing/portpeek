import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  findFreePorts,
  isPortAvailable,
  isPortListening,
  waitForPort,
} from "../src/probe.js";

const openServers: net.Server[] = [];

function startEphemeralServer(port = 0): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    openServers.push(server);
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      resolve({ server, port: addr.port });
    });
  });
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    if (srv?.listening) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

describe("portpeek socket probing", () => {
  it("detects occupied and free local TCP ports accurately", async () => {
    const { server, port } = await startEphemeralServer();

    expect(await isPortListening(port)).toBe(true);
    expect(await isPortAvailable(port)).toBe(false);

    await new Promise<void>((resolve) => server.close(() => resolve()));

    expect(await isPortListening(port)).toBe(false);
    expect(await isPortAvailable(port)).toBe(true);
  });

  it("finds multiple free ports starting from a given port", async () => {
    const freePorts = await findFreePorts({ startPort: 45100, count: 3 });
    expect(freePorts).toHaveLength(3);
    expect(new Set(freePorts).size).toBe(3);
    for (const p of freePorts) {
      expect(p).toBeGreaterThanOrEqual(45100);
    }
  });

  it("waits until a delayed server starts listening and then becomes free", async () => {
    const [targetPort] = await findFreePorts({ startPort: 46200, count: 1 });
    expect(targetPort).toBeDefined();
    const port = targetPort as number;

    let startedServer: net.Server | null = null;
    setTimeout(() => {
      startEphemeralServer(port).then(({ server }) => {
        startedServer = server;
      });
    }, 120);

    const openWait = await waitForPort(port, {
      until: "open",
      timeoutMs: 3000,
      intervalMs: 40,
    });
    expect(openWait.ready).toBe(true);

    setTimeout(() => {
      startedServer?.close();
    }, 120);

    const freeWait = await waitForPort(port, {
      until: "free",
      timeoutMs: 3000,
      intervalMs: 40,
    });
    expect(freeWait.ready).toBe(true);
  });
});
