# Load tests

Two [k6](https://k6.io) scenarios and a Node version of the live one for machines without k6.

| Script | What it does | Pass/fail thresholds |
| --- | --- | --- |
| `rest.js` | People list projects, open drawings, autosave revisions | errors < 1 %, read p95 < 300 ms, save p95 < 800 ms |
| `live.js` | People draw together over WebSockets (`ROOM_SIZE` per drawing): one change a second plus cursor moves ten times a second | ACK p95 < 200 ms, p99 < 500 ms, WELCOME p95 < 1 s, rejects < 1 % |
| `apps/api/scripts/live-load.ts` | Same as `live.js` in Node (no k6 needed) | same |

Start the API with the rate limits scaled up, otherwise the test measures the per-user limits instead of the server:

```bash
RATE_LIMIT_SCALE=1000 pnpm --filter @opencad/api start
```

```bash
k6 run load/rest.js
```

```bash
k6 run -e VUS=200 -e ROOM_SIZE=10 load/live.js
```

```bash
API_URL=http://127.0.0.1:4000 VUS=50 ROOM_SIZE=10 SECONDS=30 pnpm --filter @opencad/api exec tsx scripts/live-load.ts
```

Options: `API_URL`, `VUS`, `ROOM_SIZE`, `HOLD`/`SECONDS`, `OPS_MS` (gap between changes), `PRESENCE_MS` (gap between cursor updates).

## Results so far (23 Dec 2026, laptop, 8 cores)

These ran against the **embedded development database** (PGlite, in-process WASM, in memory), with the load generator on the same machine. That database handles one query at a time on the API's own thread, so these numbers are a floor. Production uses Postgres; measure there before sizing servers.

| People (10 per drawing) | Changes/s confirmed | ACK p50 / p95 / p99 | WELCOME p95 | Result |
| --- | --- | --- | --- | --- |
| 25 | 23 | 16 / 49 / 95 ms | 118 ms | pass |
| 50 | 44 | 46 / 275 / 425 ms | 1.3 s | p95 just over |
| 100 | 54 | 0.8 / 3.1 / 3.5 s | 7.3 s | saturated (database) |

Two fixes came out of these runs:

- **Group commit.** Each drawing applies changes in order and one writer saves everything waiting in a single transaction, instead of one transaction per change. Nobody gets an ACK or sees a change until it is saved.
- **WebSocket compression is off by default** (`LIVE_WS_DEFLATE=1` turns it on). The `ws` library compresses at most 10 messages at a time across the whole process, and small edits queued behind it: at 100 people the ACK median was 35 s with compression and 0.9 s without.

On-disk PGlite (`DATA_DIR` without `DATABASE_URL`) is much slower again: it writes to disk synchronously on the API thread. Don't load-test it.
