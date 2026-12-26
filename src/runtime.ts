import type { Plugin, World } from "@dylanebert/shallot";
import {
    client,
    type LinkFaults,
    local,
    type RecordingOptions,
    type SessionRecording,
    sessionRecording,
} from "@dylanebert/shallot/multiplayer";
import { startView } from "./arena";
import { HOSTED } from "./hosted";
import { GAME, GAME_VERSION } from "./network";

export type ServerClose = Error & { code?: number; reason?: string };
/** Which room to enter: any public one, or the one with this code. */
export interface Place {
    code?: string;
    /** Proves this page made the room, so it takes the first seat. */
    creator?: string;
}

/** The server's endpoint for an HTTP path or, for a place, its room socket. */
export function endpoint(server: URL, to: string | Place): string {
    const url = new URL(typeof to === "string" ? to : "/", server);
    const secure = ["https:", "wss:"].includes(server.protocol);
    if (typeof to === "string") {
        url.protocol = secure ? "https:" : "http:";
        return url.href;
    }
    url.protocol = secure ? "wss:" : "ws:";
    url.searchParams.set("intent", to.code ? "join" : "joinOrCreate");
    if (to.code) url.searchParams.set("code", to.code);
    if (to.creator) url.searchParams.set("creator", to.creator);
    return url.href;
}

function recordingOptions(): RecordingOptions | undefined {
    return typeof location !== "undefined" && new URLSearchParams(location.search).has("record")
        ? { gameVersion: GAME_VERSION, write() {} }
        : undefined;
}

/** Plays in a room on the hosted server. */
export function hosted(
    server: URL,
    place: Place,
    on: { room?(code: string): void; close?(error: ServerClose): void } = {},
): Topology {
    return {
        plugin: client(HOSTED, {
            url: endpoint(server, place),
            recording: recordingOptions(),
            onRoom: on.room,
            onError: on.close,
        }),
        recordings(world) {
            const value = sessionRecording(world);
            return value ? [value] : [];
        },
        pump() {},
        dispose() {},
    };
}

/** Plays alone in this tab, with a server World of its own and a bot. */
export async function solo(
    faults: LinkFaults = { minDelay: 0, maxDelay: 0, loss: 0, duplication: 0 },
): Promise<Topology> {
    const recording = recordingOptions();
    const botView = startView(1);
    let grabs = 0;
    let throws = 0;
    return local(GAME, {
        seed: 0x51a1107,
        recording: recording ? () => recording : undefined,
        faults,
        thinClients: [
            {
                seed: 812,
                input(_world, sender, tick) {
                    const phase = tick % 300;
                    if (phase === 90) grabs++;
                    if (phase === 180) throws++;
                    const swing =
                        Math.max(0, Math.min(1, (phase - 116) / 54)) *
                        Math.max(0, Math.min(1, (240 - phase) / 50));
                    const lift =
                        Math.max(0, Math.min(1, (phase - 94) / 22)) *
                        Math.max(0, Math.min(1, (166 - phase) / 29));
                    sender.record(tick + 12, "input", [
                        0,
                        tick < 25 ? 1 : 0,
                        botView.yaw + swing * 2.1,
                        (tick < 25 ? botView.pitch : -0.5) + lift * 0.95 + swing * 0.38,
                        0,
                        0,
                        grabs,
                        throws,
                    ]);
                },
            },
        ],
    });
}
export interface Topology {
    plugin: Plugin;
    recordings(world: World): SessionRecording[];
    pump(delta: number): void;
    dispose(): void;
    faults?: LinkFaults;
}
export const Network = { create: (): { topology?: Topology } => ({}) };
export function network(world: World) {
    const topology = world.resource(Network).topology;
    if (!topology) throw new Error("Network is not initialized");
    return topology;
}
