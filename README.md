# portpeek

Cross-platform, zero-dependency TypeScript CLI and Node.js library to inspect listening local ports, map ports to owning processes, probe availability, allocate free ports, and wait for local services to come online.

## Features

- **Cross-platform port inspection** — parses native OS socket tables on Windows (`netstat -ano` + `tasklist`), macOS (`lsof`), and Linux (`ss -tulnp` with `lsof` fallback).
- **Rich filtering** — filter by exact port(s), port ranges (`--range 3000-4000`), process name (`--process node`), or protocol (`tcp`/`udp`).
- **Reliable free-port finder** — probes real TCP bindings with `node:net` to return one or more guaranteed bindable local ports.
- **Service readiness waiter** — `portpeek wait <port>` blocks until a service starts listening (`--until open`) or releases its port (`--until free`), ideal for dev scripts and CI pipelines.
- **Scriptable everywhere** — clean `--json` output and predictable exit codes on every subcommand.

## Quick Start

```bash
npm install
npm run build
node dist/cli.js --help
```

Or link globally:

```bash
npm link
portpeek list
```

## CLI Usage

### List active listening ports

```bash
portpeek list
portpeek ls --range 3000-9000 --process node
portpeek ls --protocol tcp --json
```

### Find out what owns a port

```bash
portpeek who 3000
portpeek who 5432 --json
```

### Check if ports are free or occupied

```bash
# Exits 0 if all listed ports are free, 1 otherwise
portpeek check 3000 5173 8080

# Exits 0 only if all listed ports are actively accepting connections
portpeek check 5432 6379 --expect open
```

### Find available local ports

```bash
portpeek free 3000
portpeek free 8000 --count 3 --json
```

### Wait for a service to start or stop

```bash
portpeek wait 3000 --timeout 15000 --interval 200
portpeek wait 3000 --until free --timeout 5000
```

## Programmatic API

```ts
import { findFreePorts, isPortListening, waitForPort, listSystemPorts } from "portpeek";

const [port] = await findFreePorts({ startPort: 3000 });
console.log("Next available port:", port);

const ready = await waitForPort(3000, { until: "open", timeoutMs: 5000 });
console.log(ready);

const active = listSystemPorts();
console.log(active);
```

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

MIT © [Yohan K (@TranquilBeing)](./LICENSE)
