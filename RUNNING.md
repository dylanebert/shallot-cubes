# Running

`bun run dev` alone plays solo in the tab, beside a bot. To play in rooms, start the server in another terminal and open Vite's URL with `?server=ws://127.0.0.1:3001` in two tabs:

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

On Fly, five rooms are budgeted for one `performance-1x` Machine. Publish creates a `shared-cpu-4x`, which holds one, and keeps whatever size it is changed to.

## Record a tab

Open with `?record`, then hold F3 and press R to download the session so far. `bun tests/replay.ts <file>` reruns it and checks every tick's hash.

## Checks

`bun run test` runs the headless checks in `src/*.node.ts`. `bunx playwright test` runs the browser ones, after `bunx playwright install chromium`; `CAPTURE_DIR=<directory>` keeps a screenshot of each thing a visitor can see.
