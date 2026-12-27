import { parseArgs } from "node:util";
import { serveRooms } from "@dylanebert/shallot/multiplayer/bun";
import { openBudget, withBudget } from "./src/budget";
import { HOSTED, IDLE_MS, MAX_PRIVATE_ROOMS, MAX_ROOMS } from "./src/hosted";
import { withIdleLimit } from "./src/idle";
import { startMetrics } from "./src/metrics";

const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
        port: { type: "string", default: process.env.PORT ?? "3001" },
        host: { type: "string", default: "0.0.0.0" },
        rooms: { type: "string", default: String(MAX_ROOMS) },
        "idle-seconds": { type: "string", default: String(IDLE_MS / 1000) },
        /** Dollars a calendar month, UTC. */
        budget: { type: "string", default: process.env.BUDGET_USD ?? "5" },
    },
});
const port = Number(values.port);
// Port 0 takes a free port; the printed address names it.
if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("--port must be an integer in [0, 65535]");
const rooms = Number(values.rooms);
const idleMs = Number(values["idle-seconds"]) * 1000;
if (!(idleMs > 0)) throw new Error("--idle-seconds must be positive");

const budget = openBudget({
    directory: process.env.SHALLOT_DATA_DIR,
    limit: Number(values.budget),
});
const metrics = startMetrics(budget);
let turnedAway = performance.now();
const idle = withIdleLimit(HOSTED, idleMs, undefined, metrics && (() => metrics.closeAs("idle")));
const game = withBudget(idle, budget, (action) => {
    turnedAway = performance.now();
    if (action === "closed") metrics?.closeAs("budget_close");
    else metrics?.refuseBudget();
});
const server = serveRooms(metrics?.wrap(game) ?? game, {
    hostname: values.host,
    port,
    maxRooms: rooms,
    maxPrivateRooms: Math.min(MAX_PRIVATE_ROOMS, rooms),
    // The page is served from another origin.
    roomsOrigin: "*",
});
/** Long enough for a page the last request woke us for to connect and hear why it cannot play. */
const FAREWELL_MS = 10_000;
const clock = setInterval(() => {
    budget.tick();
    // Fly stops an unused Machine only every few minutes, and each visit past the budget starts it.
    if (budget.spent && performance.now() - turnedAway > FAREWELL_MS) {
        console.info("This month's budget is spent.");
        if (!metrics) server.stop();
        const final = finish();
        if (metrics) server.stop();
        if (final) void final.then(() => process.exit());
        else process.exit();
    }
}, 1000);
function finish() {
    clearInterval(clock);
    budget.tick();
    const final = metrics?.finish();
    budget.save();
    return final;
}
// Capture live rooms before Shallot's own SIGTERM listener disposes them.
if (metrics) process.prependOnceListener("SIGTERM", finish);
else process.once("SIGTERM", finish);
console.info(
    `Cubes server: ws://localhost:${server.port} (up to ${values.rooms} rooms, $${budget.dollars.toFixed(2)} of $${values.budget} spent this month)`,
);
