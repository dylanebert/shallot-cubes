import type { Plugin } from "@dylanebert/shallot";
import { type ClientId, type Game, ServerSession } from "@dylanebert/shallot/multiplayer";
import { IDLE, SEAT_CLOSED } from "./hosted";

const Activity = {
    create: () => new Map<ClientId, { at: number; input?: readonly number[] }>(),
};

/** Closes a seat whose accepted input has not changed for `idleMs`. A client sends its input every
 * tick, so arrival proves nothing. A dropped seat keeps its count: resuming is not input. */
export function withIdleLimit(
    game: Game,
    idleMs: number,
    now: () => number = () => performance.now(),
    closed?: () => void,
): Game {
    const plugin: Plugin = {
        name: "IdleLimit",
        dependencies: game.plugins,
        recovery: "stateless",
        systems: [
            {
                name: "close-idle-seats",
                group: "postFixed",
                update(world) {
                    const server = world.resource(ServerSession).server;
                    const time = now();
                    for (const [client, { at }] of world.resource(Activity))
                        if (time - at >= idleMs && server) {
                            server.disconnect(client, SEAT_CLOSED, IDLE);
                            closed?.();
                        }
                },
            },
        ],
    };
    return {
        ...game,
        plugins: [...game.plugins, plugin],
        onJoin(world, eid, connection, client, player) {
            world.resource(Activity).set(client, { at: now() });
            game.onJoin?.(world, eid, connection, client, player);
        },
        onLeave(world, eid, client, player) {
            world.resource(Activity).delete(client);
            game.onLeave?.(world, eid, client, player);
        },
        applyIntent(world, eid, tick, records, input) {
            const client = world.resource(ServerSession).server!.peers.get(eid)!.clientId;
            const activity = world.resource(Activity).get(client);
            if (input && activity) {
                const { values } = input;
                const { input: last } = activity;
                if (last && values.some((value, i) => value !== last[i])) activity.at = now();
                activity.input = values;
            }
            game.applyIntent(world, eid, tick, records, input);
        },
    };
}
