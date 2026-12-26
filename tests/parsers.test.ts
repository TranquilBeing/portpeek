import { describe, expect, it } from "vitest";
import {
  extractHostAndPort,
  filterPorts,
  parseLsofUnix,
  parseNetstatWindows,
  parsePortRange,
  parseSsLinux,
  parseTasklistCsv,
} from "../src/parsers.js";

describe("portpeek parsers", () => {
  it("extracts host and port from IPv4, wildcard, and IPv6 endpoints", () => {
    expect(extractHostAndPort("127.0.0.1:3000")).toEqual({ address: "127.0.0.1", port: 3000 });
    expect(extractHostAndPort("*:5173")).toEqual({ address: "*", port: 5173 });
    expect(extractHostAndPort("[::1]:8080")).toEqual({ address: "::1", port: 8080 });
    expect(extractHostAndPort("[::]:443")).toEqual({ address: "::", port: 443 });
    expect(extractHostAndPort("*:*")).toBeNull();
  });

  it("parses Windows netstat -ano and tasklist CSV output", () => {
    const tasklist = [
      '"node.exe","4120","Console","1","48,120 K"',
      '"postgres.exe","2096","Services","0","22,100 K"',
    ].join("\r\n");

    const netstat = [
      "Active Connections",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       4120",
      "  TCP    127.0.0.1:5432         0.0.0.0:0              LISTENING       2096",
      "  TCP    127.0.0.1:51234        127.0.0.1:3000         ESTABLISHED     4120",
      "  UDP    0.0.0.0:5353           *:*                                    4120",
    ].join("\r\n");

    const pidMap = parseTasklistCsv(tasklist);
    const entries = parseNetstatWindows(netstat, pidMap);
    expect(entries).toHaveLength(4);

    const listening = filterPorts(entries);
    expect(listening).toHaveLength(3);
    expect(listening[0]).toMatchObject({
      protocol: "tcp",
      port: 3000,
      pid: 4120,
      processName: "node.exe",
    });
    expect(listening[2]).toMatchObject({
      protocol: "tcp",
      port: 5432,
      processName: "postgres.exe",
    });
  });

  it("parses macOS/Linux lsof output", () => {
    const lsof = [
      "COMMAND   PID  USER   FD   TYPE DEVICE SIZE/OFF NODE NAME",
      "node    12345  yohan  23u  IPv6 0xabc1      0t0  TCP *:3000 (LISTEN)",
      "redis-s  8100  yohan   6u  IPv4 0xabc2      0t0  TCP 127.0.0.1:6379 (LISTEN)",
    ].join("\n");

    const entries = parseLsofUnix(lsof);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      protocol: "tcp",
      address: "*",
      port: 3000,
      pid: 12345,
      processName: "node",
      state: "LISTEN",
    });
    expect(entries[1]).toMatchObject({
      port: 6379,
      address: "127.0.0.1",
      processName: "redis-s",
    });
  });

  it("parses Linux ss -tulnp output", () => {
    const ss = [
      "Netid State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
      'tcp   LISTEN 0      511    0.0.0.0:8080       0.0.0.0:*         users:(("node",pid=9001,fd=21))',
      'tcp   LISTEN 0      128    [::1]:5432         [::]:*            users:(("postgres",pid=412,fd=7))',
      'udp   UNCONN 0      0      0.0.0.0:5353       0.0.0.0:*         users:(("avahi-daemon",pid=310,fd=12))',
    ].join("\n");

    const entries = parseSsLinux(ss);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      protocol: "tcp",
      port: 8080,
      pid: 9001,
      processName: "node",
    });
    expect(entries[1]).toMatchObject({
      protocol: "tcp",
      address: "::1",
      port: 5432,
      processName: "postgres",
    });
  });

  it("filters by range, process name, and protocol", () => {
    const entries = parseSsLinux(
      [
        "Netid State Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
        'tcp LISTEN 0 128 0.0.0.0:3000 0.0.0.0:* users:(("node",pid=1,fd=1))',
        'tcp LISTEN 0 128 0.0.0.0:3001 0.0.0.0:* users:(("vite",pid=2,fd=1))',
        'tcp LISTEN 0 128 0.0.0.0:5432 0.0.0.0:* users:(("postgres",pid=3,fd=1))',
      ].join("\n")
    );

    const range = parsePortRange("3000-3500");
    const filtered = filterPorts(entries, { ...range, process: "VITE" });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.port).toBe(3001);
  });
});
