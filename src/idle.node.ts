import { expect, setDefaultTimeout, test } from "bun:test";
import { TIMEOUT } from "@dylanebert/shallot/testing";
import { seededRooms } from "../tests/rooms";
import { withBot } from "./bot";
import { HOSTED, IDLE, IDLE_MS, SEAT_CLOSED } from "./hosted";
import { withIdleLimit } from "./idle";

setDefaultTimeout(TIMEOUT.node);
const STILL = [0, 0, 0, -0.25, 0, 0, 0, 0];

async function idleRooms() {
    let time = 0;
    const rooms = await seededRooms(withIdleLimit(withBot(HOSTED), IDLE_MS, () => time));
    return {
        ...rooms,
        /** Moves the idle clock alone, then lets every client send its input. */
        pass(ms: number) {
            time += ms;
            rooms.step(5);
        },
    };
}

test("a player who sends the same input for three minutes loses the seat for good", async () => {
    const rooms = await idleRooms();
    try {
        const player = await rooms.join();
        player.client().record(STILL);
        rooms.pass(0);
        rooms.pass(IDLE_MS - 1);
        expect(player.closes).toEqual([]);
        rooms.pass(1);
        await Promise.resolve();
        expect(player.closes).toMatchObject([{ code: SEAT_CLOSED, reason: IDLE }]);
        expect(player.resume()).toBe(false);
        // The bot was beside them and keeps nothing open.
        expect(rooms.host.list()).toEqual([]);
    } finally {
        rooms.dispose();
    }
});

test("any changed input restarts the three minutes, for that player alone", async () => {
    const rooms = await idleRooms();
    try {
        const active = await rooms.join();
        const away = await rooms.join();
        for (const player of [active, away]) player.client().record(STILL);
        rooms.pass(0);
        rooms.pass(IDLE_MS - 1);
        active.client().record([0, 0, 0.001, -0.25, 0, 0, 0, 0]);
        rooms.pass(0);
        rooms.pass(1);
        await Promise.resolve();
        expect(active.closes).toEqual([]);
        expect(away.closes).toMatchObject([{ reason: IDLE }]);
        rooms.pass(IDLE_MS);
        await Promise.resolve();
        expect(active.closes).toMatchObject([{ reason: IDLE }]);
    } finally {
        rooms.dispose();
    }
});

test("refused input is not activity", async () => {
    const rooms = await idleRooms();
    try {
        const player = await rooms.join();
        player.client().record(STILL);
        rooms.pass(0);
        rooms.pass(IDLE_MS - 1);
        player.client().record([2, 0, 0, -0.25, 0, 0, 0, 0]);
        rooms.pass(0);
        rooms.pass(1);
        await Promise.resolve();
        expect(player.closes).toMatchObject([{ reason: IDLE }]);
    } finally {
        rooms.dispose();
    }
});

test("dropping and resuming does not restart the three minutes", async () => {
    const rooms = await idleRooms();
    try {
        const player = await rooms.join();
        player.client().record(STILL);
        rooms.pass(0);
        rooms.pass(IDLE_MS - 1);
        player.cut();
        rooms.pass(0);
        expect(player.resume()).toBe(true);
        rooms.pass(0);
        expect(player.closes).toEqual([]);
        rooms.pass(1);
        await Promise.resolve();
        expect(player.closes).toMatchObject([{ code: SEAT_CLOSED, reason: IDLE }]);
    } finally {
        rooms.dispose();
    }
});

test("a seat that runs out while dropped cannot be resumed", async () => {
    const rooms = await idleRooms();
    try {
        const player = await rooms.join();
        await rooms.join();
        player.client().record(STILL);
        rooms.pass(0);
        rooms.pass(IDLE_MS - 1);
        player.cut();
        rooms.pass(1);
        expect(player.resume()).toBe(false);
    } finally {
        rooms.dispose();
    }
});
