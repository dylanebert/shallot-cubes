import { createApp, type World } from "@dylanebert/shallot";
import { type Game, local } from "@dylanebert/shallot/multiplayer";
import { ConnectionSlot, ClientSession } from "../src/network";

/** Rooms over seeded links, stepped by the caller. Each player is a headless client. */
export async function seededRooms(game: Game, maxRooms?: number) {
    const host = await local(game, {
        rooms: true,
        maxRooms,
        seed: 7,
        faults: { minDelay: 0, maxDelay: 0, loss: 0, duplication: 0 },
    });
    const players = new Set<Player>();
    type Player = Awaited<ReturnType<typeof join>>;
    function step(ticks = 1) {
        for (let i = 0; i < ticks; i++) {
            host.pump(1 / 60 + 1e-9);
            for (const { world } of players) world.step(1 / 60);
        }
    }
    async function join(code?: string, creator?: string) {
        const seat = await host.join(code, creator);
        const app = await createApp({ defaults: false, plugins: [seat.plugin] });
        const world: World = app.world;
        const player = {
            ...seat,
            world,
            closes: [] as { code?: number; reason?: string }[],
            client: () => world.resource(ClientSession).client!,
            /** Seats this player sees taken, the bot's included. */
            taken: () =>
                [...world.query([ConnectionSlot])].map((e) => world.get(e, ConnectionSlot)!.slot),
            quit() {
                players.delete(player);
                seat.leave();
                app.dispose();
            },
        };
        players.add(player);
        world.step(1 / 60);
        player.client().intent.connection.onError = (error) => player.closes.push(error);
        step(2);
        return player;
    }
    return {
        host,
        join,
        step,
        dispose() {
            for (const player of players) player.quit();
            host.dispose();
        },
    };
}
