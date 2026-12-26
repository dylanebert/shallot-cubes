import { parseArgs } from "node:util";
import { serveRooms } from "@dylanebert/shallot/multiplayer/bun";
import { withBot } from "./src/bot";
import { HOSTED, IDLE_MS, MAX_ROOMS } from "./src/hosted";
import { withIdleLimit } from "./src/idle";

const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
        port: { type: "string", default: process.env.PORT ?? "3001" },
        host: { type: "string", default: "0.0.0.0" },
        rooms: { type: "string", default: String(MAX_ROOMS) },
        "idle-seconds": { type: "string", default: String(IDLE_MS / 1000) },
    },
});
const port = Number(values.port);
// Port 0 takes a free port; the printed address names it.
if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("--port must be an integer in [0, 65535]");
const server = serveRooms(withIdleLimit(withBot(HOSTED), Number(values["idle-seconds"]) * 1000), {
    hostname: values.host,
    port,
    maxRooms: Number(values.rooms),
    // The page is served from another origin.
    roomsOrigin: "*",
});
console.info(`Cubes server: ws://localhost:${server.port} (up to ${values.rooms} rooms)`);
