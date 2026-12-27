import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "@dylanebert/shallot";
import { type Game, ServerSession } from "@dylanebert/shallot/multiplayer";
import { BUDGET_CLOSE, OVER_BUDGET } from "./hosted";

/** https://fly.io/docs/about/pricing on 2026-12-26: performance-1x with 2 GB in iad is $33.00 for
 * 30 days, billed by the second while started. */
const MACHINE_USD_PER_HOUR = 33 / 720;
/** Same page: Fly bills what a visitor is sent at the rate of the edge that serves them, $0.02 in
 * North America and Europe, $0.04 in Asia Pacific, Oceania and South America and $0.12 in Africa
 * and India, and the trip between that edge and the Machine at $0.006, $0.015 or $0.05 each way.
 * The Fly-Region header names the edge, but Shallot shows a game no request headers, so every
 * byte is priced at the middle rate. */
const DATA_USD_PER_GB = 0.04;
const SAVE_MS = 30_000;

interface Spend {
    /** Calendar month in UTC, as 2026-12. */
    month: string;
    seconds: number;
    bytes: number;
}

/** Adds up what this month's running time and sent bytes cost. With a directory the record survives
 * a restart; a crash loses what came after the last save, at most 30 seconds. An unreadable record
 * throws rather than start the month again. */
export function openBudget(options: {
    directory?: string;
    limit: number;
    /** Milliseconds since 1970. */
    now?: () => number;
}) {
    const { directory, limit } = options;
    if (!(limit > 0)) throw new Error("The budget must be a positive number of dollars");
    const now = options.now ?? Date.now;
    const file = directory && join(directory, "spend.json");
    let counted = now();
    let saved = counted;
    let spend: Spend =
        file && existsSync(file)
            ? JSON.parse(readFileSync(file, "utf8"))
            : { month: "", seconds: 0, bytes: 0 };
    // Report process bytes from the existing meter, excluding any usage loaded at startup.
    let bytesBeforeMonth = -spend.bytes;
    const budget = {
        limit,
        sent(bytes: number) {
            spend.bytes += bytes;
        },
        get bytes() {
            return bytesBeforeMonth + spend.bytes;
        },
        get dollars() {
            return (
                (spend.seconds / 3600) * MACHINE_USD_PER_HOUR +
                (spend.bytes / 1e9) * DATA_USD_PER_GB
            );
        },
        get spent() {
            return budget.dollars >= limit;
        },
        /** Counts the time since the last call. Call it every second. */
        tick() {
            const time = now();
            const month = new Date(time).toISOString().slice(0, 7);
            // A clock that steps back must not forgive the month.
            if (month > spend.month) {
                bytesBeforeMonth += spend.bytes;
                spend = { month, seconds: 0, bytes: 0 };
            }
            // A longer gap between ticks is the clock being set, not time that ran.
            spend.seconds += Math.max(0, Math.min(60_000, time - counted)) / 1000;
            counted = time;
            if (Math.abs(time - saved) >= SAVE_MS) budget.save();
        },
        save() {
            saved = now();
            if (!file || !directory) return;
            mkdirSync(directory, { recursive: true });
            writeFileSync(`${file}.next`, JSON.stringify(spend));
            renameSync(`${file}.next`, file);
        },
    };
    budget.tick();
    return budget;
}
export type Budget = ReturnType<typeof openBudget>;

/** Meters what each player is sent. Once the budget is spent it closes every seat and refuses new ones. */
export function withBudget(
    game: Game,
    budget: Budget,
    turnedAway: (action: "refused" | "closed") => void = () => {},
): Game {
    const plugin: Plugin = {
        name: "Budget",
        dependencies: game.plugins,
        recovery: "stateless",
        systems: [
            {
                name: "close-spent-seats",
                group: "postFixed",
                update(world) {
                    if (!budget.spent) return;
                    const server = world.resource(ServerSession).server;
                    for (const { clientId } of [...(server?.peers.values() ?? [])]) {
                        server?.disconnect(clientId, BUDGET_CLOSE, OVER_BUDGET);
                        turnedAway("closed");
                    }
                },
            },
        ],
    };
    return {
        ...game,
        plugins: [...game.plugins, plugin],
        async onAuth() {
            if (!budget.spent) return { playerId: crypto.randomUUID() };
            turnedAway("refused");
            return { reason: OVER_BUDGET };
        },
        onJoin(world, eid, connection, client, player) {
            // Shallot reports no total for a host, so count at the seat's transport, which a resume keeps.
            const { send } = connection;
            connection.send = (bytes) => {
                budget.sent(bytes.byteLength);
                send.call(connection, bytes);
            };
            game.onJoin?.(world, eid, connection, client, player);
        },
    };
}
