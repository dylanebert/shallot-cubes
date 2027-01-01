import { expect, setDefaultTimeout, test } from "bun:test";
import { GlobalTransform, Transform } from "@dylanebert/shallot";
import { IntentSender } from "@dylanebert/shallot/multiplayer";
import { createSession } from "@dylanebert/shallot/multiplayer/testing";
import { TIMEOUT } from "@dylanebert/shallot/testing";
import { GAME, scene } from "./network";
import { PlayerInput } from "./player";

setDefaultTimeout(TIMEOUT.node);
const invalid = [
    ["extra target entity", [0, 1, 0, 0, 0, 0, 1, 0, 4]],
    ["missing field", [0, 1, 0, 0, 0, 0, 0]],
    ["nonfinite movement", [0, NaN, 0, 0, 0, 0, 0, 0]],
    ["nonfinite yaw", [0, 1, Infinity, 0, 0, 0, 0, 0]],
    ["lateral speed", [2, 0, 0, 0, 0, 0, 0, 0]],
    ["forward speed", [0, 2, 0, 0, 0, 0, 0, 0]],
    ["unbounded yaw", [0, 1, 1e7, 0, 0, 0, 0, 0]],
    ["pitch", [0, 1, 0, Math.PI, 0, 0, 0, 0]],
    ["sprint", [0, 1, 0, 0, 2, 0, 0, 0]],
    ["fractional jump", [0, 1, 0, 0, 0, 0.5, 0, 0]],
    ["negative jump", [0, 1, 0, 0, 0, -1, 0, 0]],
    ["overflowed jump", [0, 1, 0, 0, 0, 2 ** 32, 0, 0]],
    ["fractional grab", [0, 1, 0, 0, 0, 0, 0.5, 0]],
    ["negative grab", [0, 1, 0, 0, 0, 0, -1, 0]],
    ["overflowed grab", [0, 1, 0, 0, 0, 0, 2 ** 32, 0]],
    ["fractional throw", [0, 1, 0, 0, 0, 0, 0, 0.5]],
    ["negative throw", [0, 1, 0, 0, 0, 0, 0, -1]],
    ["overflowed throw", [0, 1, 0, 0, 0, 0, 0, 2 ** 32]],
] as const;

test("server refuses every malformed intent, and still takes the next valid one", async () => {
    const session = await createSession(GAME, { seed: 5, clients: 1 });
    const { world } = session.server;
    try {
        const player = scene(world).players[0]!.player;
        const input = new IntentSender(session.clients[0]!.connection!);
        const send = async (values: readonly number[]) => {
            input.record(world.time.fixedTick + 1, "input", [...values]);
            input.flush();
            await session.step(session.server, 2);
            return world.get(player, PlayerInput);
        };
        const { translation } = world.storage(GlobalTransform);
        const start = [translation.x.get(player), translation.z.get(player)];
        for (const [name, values] of invalid) {
            const read = await send(values);
            expect([...(read?.move ?? [0, 0])], name).toEqual([0, 0]);
            for (const field of ["sprint", "jumpPresses", "grabPresses", "throwPresses"] as const)
                expect(read?.[field] ?? 0, `${name}: ${field}`).toBe(0);
        }
        expect([translation.x.get(player), translation.z.get(player)]).toEqual(start);
        expect([...(await send([0, 1, 0, 0, 1, 0, 1, 0]))!.move]).toEqual([0, 1]);
    } finally {
        await session.dispose();
    }
});

test("the connection selects the avatar; operations and requested future ticks cannot move another player", async () => {
    const session = await createSession(GAME, { seed: 1, clients: 2 });
    const app = session.server;
    try {
        const [own, other] = scene(app.world).players;
        const ownZ = app.world.get(own!.player, Transform)!.translation[2];
        const [otherX, , otherZ] = app.world.get(other!.player, Transform)!.translation;
        const input = new IntentSender(session.clients[0]!.connection!);
        input.record(1, "operation", [0, 1, 0, 0, 0, 0, 0, 0]);
        input.flush();
        await session.step(session.server);
        const pose = app.world.storage(GlobalTransform).translation;
        expect(pose.z.get(own!.player)).toBe(ownZ);
        input.record(10, "input", [0, 1, 0, 0, 0, 0, 0, 0]);
        input.flush();
        await session.step(session.server, 8);
        expect(pose.z.get(own!.player)).toBe(ownZ);
        await session.step(session.server);
        expect(pose.z.get(own!.player)).toBeLessThan(ownZ);
        expect(pose.x.get(other!.player)).toBe(otherX);
        expect(pose.z.get(other!.player)).toBe(otherZ);
        await session.step(session.server, 30);
        expect(pose.z.get(other!.player)).toBe(otherZ);
    } finally {
        await session.dispose();
    }
});
