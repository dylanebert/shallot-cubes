import type { Plugin, World } from "@dylanebert/shallot";
import {
    client,
    type LinkFaults,
    local,
    type RecordingOptions,
    type SessionRecording,
    sessionRecording,
} from "@dylanebert/shallot/multiplayer";
import { withBot } from "./bot";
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

/** A socket that neither opens nor fails in this long counts as no answer. */
const OPEN_MS = 10_000;

/** Plays in a room on the hosted server. */
export function hosted(
    server: URL,
    place: Place,
    on: {
        room?(code: string): void;
        close?(error: ServerClose): void;
        retry?(delay: number, retry: () => void): () => void;
    } = {},
): Topology {
    const plugin = client(HOSTED, {
        url: endpoint(server, place),
        recording: recordingOptions(),
        onRoom: on.room,
        onError: on.close,
        retryAfter: on.retry,
    });
    return {
        plugin: {
            ...plugin,
            async initialize(world, progress) {
                let timer: ReturnType<typeof setTimeout> | undefined;
                const late = new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error("The socket did not open")), OPEN_MS);
                });
                try {
                    await Promise.race([plugin.initialize!(world, progress), late]);
                } finally {
                    clearTimeout(timer);
                }
            },
        },
        recordings(world) {
            const value = sessionRecording(world);
            return value ? [value] : [];
        },
        pump() {},
        dispose() {},
    };
}

/** The game as one tab plays it: a lone player always has the bot. */
export const SOLO = withBot(GAME);

/** Plays alone in this tab, with a server World of its own and a bot. */
export async function solo(
    faults: LinkFaults = { minDelay: 0, maxDelay: 0, loss: 0, duplication: 0 },
): Promise<Topology> {
    const recording = recordingOptions();
    return local(SOLO, {
        seed: 0x51a1107,
        recording: recording ? () => recording : undefined,
        faults,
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
