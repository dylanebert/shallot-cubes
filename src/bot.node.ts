import { expect, setDefaultTimeout, test } from "bun:test";
import { GlobalTransform } from "@dylanebert/shallot";
import { createSession } from "@dylanebert/shallot/multiplayer/testing";
import { TIMEOUT } from "@dylanebert/shallot/testing";
import { seededRooms } from "../tests/rooms";
import { startPosition } from "./arena";
import { withBot } from "./bot";
import { HeldCube } from "./cubes";
import { company, GAME, scene } from "./network";

setDefaultTimeout(TIMEOUT.node);

test("the bot plays while one player is in the room and never takes a seat", async () => {
    const rooms = await seededRooms(withBot(GAME), 1);
    try {
        const first = await rooms.join();
        rooms.step(60);
        expect(first.taken().sort()).toEqual([0, 1]);
        expect(company(first.world)).toEqual({ people: 1, bots: 1 });
        // The host counts one seat: a bot is neither a player nor a connection.
        expect(rooms.host.list()).toMatchObject([{ clients: 1 }]);

        const second = await rooms.join();
        expect(second.client().slot).toBe(1);
        expect(first.taken().sort()).toEqual([0, 1]);
        for (const { world } of [first, second])
            expect(company(world)).toEqual({ people: 2, bots: 0 });
        const { translation } = second.world.get(
            scene(second.world).players[1]!.player,
            GlobalTransform,
        )!;
        const [x, z] = startPosition(1);
        expect([translation[0], translation[2]]).toEqual([
            expect.closeTo(x, 1),
            expect.closeTo(z, 1),
        ]);

        // With one room, a seat the bot held would refuse the third or fourth.
        const others = [await rooms.join(), await rooms.join()];
        expect(others.map((player) => player.client().slot)).toEqual([2, 3]);
        for (const player of [first, ...others]) player.quit();
        rooms.step(5);
        expect(second.taken().sort()).toEqual([0, 1]);
        expect(second.client().slot).toBe(1);
        second.quit();
        rooms.step();
        expect(rooms.host.list()).toEqual([]);
    } finally {
        rooms.dispose();
    }
});

test("the bot is still grabbing and throwing after three minutes", async () => {
    const session = await createSession(withBot(GAME), { seed: 1, clients: 1 });
    try {
        const { world } = session.server;
        const { cubes } = scene(world);
        const seats = world.storage(HeldCube).seat;
        const grabs = [0, 0, 0];
        for (let minute = 0, held = false; minute < 3; minute++)
            for (let tick = 0; tick < 3600; tick++) {
                await session.step(session.server);
                const holding = cubes.some((cube) => seats.get(cube) === 2);
                if (holding && !held) grabs[minute]!++;
                held = holding;
            }
        expect(Math.min(...grabs)).toBeGreaterThan(8);
    } finally {
        await session.dispose();
    }
});
