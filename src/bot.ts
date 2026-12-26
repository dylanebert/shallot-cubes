import { GlobalTransform, type Plugin, type World } from "@dylanebert/shallot";
import { type Game, Replicate, RoomBot, ServerSession } from "@dylanebert/shallot/multiplayer";
import { SLOTS, startView } from "./arena";
import { Cubes, HeldCube } from "./cubes";
import { applyInput, clearSeat, ConnectionSlot, scene } from "./network";
import { DrivePlayerSystem } from "./player";

/** Company for a lone player: input for an empty avatar, with no connection and no seat of its own. */
interface Bot {
    seat: number;
    /** Tells clients the avatar is occupied, as a player's connection entity does. */
    entity: number;
    yaw: number;
    pitch: number;
    grabs: number;
    throws: number;
    /** Ticks since it last grabbed, threw or changed its mind about a cube. */
    waited: number;
    /** How many nearer cubes it has given up on. */
    skipped: number;
}
const Company = { create: (): { bot?: Bot } => ({}) };

const TURN = 0.05;
const REACH = 2.6;
const CARRY_TICKS = 90;
const REST_TICKS = 120;
const PATIENCE_TICKS = 300;

const turn = (from: number, to: number) => {
    const angle = Math.atan2(Math.sin(to - from), Math.cos(to - from));
    return from + Math.max(-TURN, Math.min(TURN, angle));
};

/** Walks to the nearest free cube, picks it up, turns and throws it across the floor. */
function play(world: World, bot: Bot): number[] {
    const { cubes, players } = scene(world);
    const at = world.storage(GlobalTransform).translation;
    const { player } = players[bot.seat]!;
    const [x, y, z] = [at.x.get(player), at.y.get(player) + 0.7, at.z.get(player)];
    const seats = world.storage(HeldCube).seat;
    let forward = 0;
    bot.waited++;
    if (cubes.some((cube) => seats.get(cube) === bot.seat + 1)) {
        // Toward the middle of the floor, so what it throws stays on it.
        bot.yaw = turn(bot.yaw, Math.atan2(x - 2.5, z - 13));
        bot.pitch = turn(bot.pitch, 0.05);
        if (bot.waited > CARRY_TICKS) {
            bot.throws++;
            bot.waited = bot.skipped = 0;
        }
    } else {
        const free = cubes
            .filter((cube) => seats.get(cube) === 0)
            .map((cube) => ({
                cube,
                away: Math.hypot(at.x.get(cube) - x, at.z.get(cube) - z),
            }))
            .sort((a, b) => a.away - b.away);
        const target = free[bot.skipped % Math.max(1, free.length)];
        if (target) {
            const yaw = Math.atan2(x - at.x.get(target.cube), z - at.z.get(target.cube));
            const pitch = Math.atan2(at.y.get(target.cube) - y, target.away);
            bot.yaw = turn(bot.yaw, yaw);
            bot.pitch = turn(bot.pitch, pitch);
            const facing = Math.cos(yaw - bot.yaw) > 0.999 && Math.abs(pitch - bot.pitch) < 0.05;
            if (target.away > REACH) forward = Math.cos(yaw - bot.yaw) > 0.9 ? 1 : 0;
            else if (facing && bot.waited > REST_TICKS) {
                bot.grabs++;
                bot.waited = 0;
            }
            if (bot.waited > PATIENCE_TICKS) {
                bot.skipped++;
                bot.waited = REST_TICKS;
            }
        }
    }
    return [0, forward, bot.yaw, bot.pitch, 0, 0, bot.grabs, bot.throws];
}

function arrive(world: World, taken: number): Bot {
    // Seat 1 stands in the first player's view.
    const seat = taken === 1 ? 0 : 1;
    const entity = world.create();
    world.add(entity, ConnectionSlot, { slot: seat });
    world.add(entity, RoomBot);
    world.add(entity, Replicate, { rule: SLOTS.length + 1 + seat });
    return {
        seat,
        entity,
        ...startView(seat),
        grabs: 0,
        throws: 0,
        waited: REST_TICKS / 2,
        skipped: 0,
    };
}

/** Adds a bot that plays while exactly one player is in the game. It leaves before a second player
 * is given an avatar, so it never holds one a player needs. */
export function withBot(game: Game): Game {
    const dismiss = (world: World) => {
        const company = world.resource(Company);
        const { bot } = company;
        if (!bot) return;
        company.bot = undefined;
        world.destroy(bot.entity);
        clearSeat(world, bot.seat);
    };
    const plugin: Plugin = {
        name: "Bot",
        dependencies: game.plugins,
        recovery: "stateless",
        systems: [
            {
                name: "play-bot",
                group: "fixed",
                before: [DrivePlayerSystem, ...Cubes.systems!],
                update(world) {
                    const server = world.resource(ServerSession).server;
                    if (!server) return;
                    const company = world.resource(Company);
                    const [alone, second] = server.peers.keys();
                    if (alone === undefined || second !== undefined) return dismiss(world);
                    company.bot ??= arrive(world, world.get(alone, ConnectionSlot)!.slot);
                    const { player } = scene(world).players[company.bot.seat]!;
                    applyInput(world, player, play(world, company.bot));
                },
            },
        ],
    };
    return {
        ...game,
        plugins: [...game.plugins, plugin],
        onJoin(world, ...joined) {
            dismiss(world);
            game.onJoin?.(world, ...joined);
        },
    };
}
