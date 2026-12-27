# Running

`bun run dev` alone plays solo in the tab. To play in rooms, start the server in another terminal and open Vite's URL with `?server=ws://127.0.0.1:3001` in two tabs:

```sh
bun server.ts --host 127.0.0.1
```

`bunx shallot share` puts both behind one HTTPS link for other devices.

## What the page does

- It quick-joins a public room, or the room in `?room=<code>`
- It plays solo, says why and offers one press to try again when every room is full, the server does not answer, the seat was idle or the month's budget is spent. It never rejoins by itself once a seat is lost
- It holds the loading screen up to 6 seconds for a stopped Machine to start. Past that it plays solo, and offers one press to join once the server answers

## The server

| Flag | Default | |
| --- | --- | --- |
| `--rooms` | 5 | Rooms at once, 3 of them private at most. A visitor who needs another plays solo |
| `--idle-seconds` | 180 | Time without a changed input before a seat closes |
| `--budget`, or `BUDGET_USD` | 5 | Dollars a calendar month, UTC. Once spent, the server closes every seat, admits no one and exits |

The budget is the server's own sum of running time and bytes sent, at the prices in `src/budget.ts`, kept in `$SHALLOT_DATA_DIR/spend.json`. Without that variable it lasts only as long as the process. It leaves out storage, about $0.15 a month for the volume, and prices all data at $0.04/GB, which is more than Fly charges for visitors in North America and Europe and less than for those in Africa and India. Fly itself stops nothing at an amount: its spend alerts only send mail.

To host a copy, give it your own app name: `bunx shallot publish --server fly`. Five rooms need one `performance-1x` Machine. Publish creates a `shared-cpu-4x`, which holds one, and keeps whatever size it is changed to.

## Server metrics

With `DD_API_KEY` set, the server sends aggregates to Datadog every 10 seconds and once as it exits; without it, none. `DD_SITE` selects the Datadog site (default `datadoghq.com`). A failed batch is dropped. A stopped Machine sends nothing, which is normal.

Set the key from a terminal. This keeps it out of the shell's history, and applies at the next deploy.

```sh
bash -c 'set +x; read -rsp "Datadog API key: " key && { printf "\n" >&2; printf "DD_API_KEY=%s\n" "$key" | flyctl secrets import --stage --app shallot-cubes; }'
```

Before a deploy, set the commit it comes from the same way:

```sh
printf 'SHALLOT_VERSION=%s\n' "$(git rev-parse HEAD)" | flyctl secrets import --stage --app shallot-cubes
```

All metrics have the `shallot.cubes.` prefix and the tags `service:shallot-cubes`, `env` (`prod` on Fly, as the page reports, `local` elsewhere), `version` (the staged commit or `unknown`) and `region` (`FLY_REGION` or `unknown`). There are at most 19 series per env/version/region combination:

| Question | Metrics |
| --- | --- |
| Can people join? | `joins` (new human admissions, not resumes), `refusals` (`reason:over_budget`) |
| Is play keeping up? | `ticks_per_second` (slowest live room with at least one second of observation; no point without one); `event_loop_delay_ms.p50`, `.p95` and `.max` (process stalls, not tick execution time) |
| Why did seats close? | `closes` (`reason:left`, by the button or by closing the page; `reason:lost`, a dropped connection or a page that died, counted once its 10 seconds to resume pass; `reason:idle`; `reason:over_budget`; `reason:other`, a fault) |
| Is there room, and what does it cost? | `rooms` (live Worlds, not reservations), `players` (occupied seats, including those held for a dropped player), `bytes_sent`, `cpu_percent` (100 = one core), `rss_bytes`, `month_spend_usd`, `month_limit_usd`, `uptime_seconds` |

Joins, refusals, closes and bytes are counts per collection interval; the other metrics are gauges. `bytes_sent` includes attempted game sends and the previous intake payload. Intake JSON bytes also count toward month spend; the estimate excludes HTTP, TLS and WebSocket framing. No room codes, addresses or player identifiers are sent.

Visitors refused because the server is full are not counted here: Shallot does not tell the game.

## Record a tab

Open with `?record`, then hold F3 and press R to download the session so far. `bun tests/replay.ts <file>` reruns it and checks every tick's hash.

## Checks

`bun run test` runs the headless checks in `src/*.node.ts`. `bunx playwright test` runs the browser ones, after `bunx playwright install chromium`; `CAPTURE_DIR=<directory>` keeps a screenshot of each thing a visitor can see.
