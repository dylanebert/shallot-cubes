import { expect, setDefaultTimeout, test } from "bun:test";
import { GlobalTransform } from "@dylanebert/shallot";
import { TIMEOUT } from "@dylanebert/shallot/testing";
import { seededRooms } from "../tests/rooms";
import { startPosition } from "./arena";
import { HOSTED } from "./hosted";
import { players, scene } from "./network";

setDefaultTimeout(TIMEOUT.node);

test("a left seat is counted out, and its next player begins at its start", async () => {
    const rooms = await seededRooms(HOSTED);
    try {
        const first = await rooms.join();
        expect(players(first.world)).toBe(1);
        const second = await rooms.join();
        const at = (world = first.world) =>
            world.get(scene(world).players[1]!.player, GlobalTransform)!.translation;
        const [x, z] = startPosition(1);
        const away = ([px, , pz]: readonly number[]) => Math.hypot(px! - x, pz! - z);
        second.client().record([0, 1, 0, 0, 0, 0, 0, 0]);
        rooms.step(60);
        expect(players(first.world)).toBe(2);
        expect(away(at())).toBeGreaterThan(2);
        second.quit();
        rooms.step(5);
        expect(players(first.world)).toBe(1);
        const next = await rooms.join();
        expect(next.client().slot).toBe(1);
        expect(away(at(next.world))).toBeLessThan(0.05);
    } finally {
        rooms.dispose();
    }
});

test("a player takes the lowest free seat, never one that is held", async () => {
    const rooms = await seededRooms(HOSTED, 1);
    try {
        const seated = new Map<number, Awaited<ReturnType<typeof rooms.join>>>();
        const join = async () => {
            const player = await rooms.join();
            const { slot } = player.client();
            expect(seated.has(slot)).toBe(false);
            seated.set(slot, player);
            return slot;
        };
        const leave = (slot: number) => {
            seated.get(slot)!.quit();
            seated.delete(slot);
            rooms.step(5);
        };
        expect([await join(), await join(), await join()]).toEqual([0, 1, 2]);
        leave(1);
        leave(0);
        expect([await join(), await join(), await join()]).toEqual([0, 1, 3]);
        leave(2);
        expect(await join()).toBe(2);
    } finally {
        rooms.dispose();
    }
});
