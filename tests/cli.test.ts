import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import type { PortSystemAdapter } from "../src/types.js";

const servers: net.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s?.listening) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  }
});

const mockAdapter: PortSystemAdapter = {
  listPorts: () => [
    {
      protocol: "tcp",
      address: "0.0.0.0",
      port: 3000,
      state: "LISTEN",
      pid: 1001,
      processName: "node",
    },
    {
      protocol: "tcp",
      address: "127.0.0.1",
      port: 5432,
      state: "LISTEN",
      pid: 2002,
      processName: "postgres",
    },
  ],
};

async function runCaptured(argv: string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(argv, {
    stdout: (l) => stdout.push(l),
    stderr: (l) => stderr.push(l),
    adapter: mockAdapter,
  });
  return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
}

describe("portpeek CLI", () => {
  it("lists and filters mocked system ports in table and JSON formats", async () => {
    const tableRes = await runCaptured(["list", "--process", "node"]);
    expect(tableRes.code).toBe(0);
    expect(tableRes.stdout).toContain("3000");
    expect(tableRes.stdout).not.toContain("5432");

    const whoRes = await runCaptured(["who", "5432", "--json"]);
    expect(whoRes.code).toBe(0);
    const parsed = JSON.parse(whoRes.stdout) as Array<{ processName: string }>;
    expect(parsed[0]?.processName).toBe("postgres");
  });

  it("finds free ports and checks live sockets", async () => {
    const freeRes = await runCaptured(["free", "47100", "--count", "2", "--json"]);
    expect(freeRes.code).toBe(0);
    const { ports } = JSON.parse(freeRes.stdout) as { ports: number[] };
    expect(ports).toHaveLength(2);

    const targetPort = ports[0] as number;
    const freeCheck = await runCaptured(["check", String(targetPort)]);
    expect(freeCheck.code).toBe(0);
    expect(freeCheck.stdout).toContain("FREE");

    const srv = net.createServer();
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(targetPort, "127.0.0.1", resolve));

    const openCheck = await runCaptured(["check", String(targetPort), "--expect", "open"]);
    expect(openCheck.code).toBe(0);
    expect(openCheck.stdout).toContain("IN USE");
  });
});
