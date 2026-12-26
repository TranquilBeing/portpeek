export type Protocol = "tcp" | "udp";

export interface PortEntry {
  protocol: Protocol;
  address: string;
  port: number;
  state: string;
  pid: number | null;
  processName: string | null;
}

export interface PortFilter {
  ports?: number[];
  minPort?: number;
  maxPort?: number;
  protocol?: Protocol;
  process?: string;
  listeningOnly?: boolean;
}

export interface PortStatus {
  port: number;
  host: string;
  listening: boolean;
  available: boolean;
  owner?: PortEntry;
}

export interface FreePortOptions {
  startPort?: number;
  endPort?: number;
  count?: number;
  host?: string;
}

export interface WaitPortOptions {
  host?: string;
  until?: "open" | "free";
  timeoutMs?: number;
  intervalMs?: number;
}

export interface WaitPortResult {
  port: number;
  host: string;
  until: "open" | "free";
  ready: boolean;
  elapsedMs: number;
  attempts: number;
}

export interface PortSystemAdapter {
  listPorts(): PortEntry[];
}
