import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import type { World } from "@dylanebert/shallot";
import type { Game } from "@dylanebert/shallot/multiplayer";
import type { Budget } from "./budget";
import { BUDGET_CLOSE, IDLE_CLOSE } from "./hosted";

const PERIOD_MS = 10_000;
const DEADLINE_MS = 1_900;
const SITES = new Set([
    "datadoghq.com", "us3.datadoghq.com", "us5.datadoghq.com", "datadoghq.eu",
    "ap1.datadoghq.com", "ap2.datadoghq.com", "ddog-gov.com", "us2.ddog-gov.com",
]);

const CLOSES = ["left", "lost", "idle", "over_budget", "other"] as const;

/** Leaving in the page is 4000; closing or reloading it is 1001. A page that dies, a dropped network
 * (1006) and one that stopped answering (1013) look alike. The rest are faults. */
function closeReason(code?: number): (typeof CLOSES)[number] {
    switch (code) {
        case 4000: case 1000: case 1001: case 1005: return "left";
        case 1006: case 1013: return "lost";
        case IDLE_CLOSE: return "idle";
        case BUDGET_CLOSE: return "over_budget";
        default: return "other";
    }
}
interface Series {
    metric: string;
    type: 1 | 3;
    points: { timestamp: number; value: number }[];
    tags: string[];
    interval?: number;
}

function everyPeriod(run: () => void) {
    const timer = setInterval(run, PERIOD_MS);
    timer.unref();
    return () => clearInterval(timer);
}

interface MetricsOptions {
    env?: NodeJS.ProcessEnv;
    post?: (url: string, init: RequestInit) => Promise<Response>;
    now?: () => number;
    wall?: () => number;
    repeat?: typeof everyPeriod;
}

export function startMetrics(budget: Budget, {
    env = process.env, post = fetch, now = () => performance.now(), wall = Date.now, repeat = everyPeriod,
}: MetricsOptions = {}) {
    const key = env.DD_API_KEY;
    const site = env.DD_SITE ?? "datadoghq.com";
    if (!key || !SITES.has(site)) return;
    const tags = [
        "service:shallot-cubes",
        `env:${env.FLY_APP_NAME ? "prod" : "local"}`,
        `version:${/^[a-f0-9]{40}$/.test(env.SHALLOT_VERSION ?? "") ? env.SHALLOT_VERSION : "unknown"}`,
        `region:${/^[a-z]{3}$/.test(env.FLY_REGION ?? "") ? env.FLY_REGION : "unknown"}`,
    ];
    const rooms = new Map<World, { ticks: number; since: number; seats: number }>();
    const counts = { joins: 0, refusals: 0 };
    const closes = { left: 0, lost: 0, idle: 0, over_budget: 0, other: 0 };
    let previous = now();
    let bytes = budget.bytes;
    let cpu = process.cpuUsage();
    const delay = monitorEventLoopDelay({ resolution: 10 });
    delay.enable();

    function snapshot() {
        const at = now();
        const elapsed = Math.max(1, at - previous);
        previous = at;
        const timestamp = Math.floor(wall() / 1000);
        const series: Series[] = [];
        function add(name: string, value: number, reason?: string, count = false) {
            series.push({
                metric: `shallot.cubes.${name}`, type: count ? 1 : 3,
                points: [{ timestamp, value }], tags: reason ? [...tags, `reason:${reason}`] : tags,
                ...(count ? { interval: Math.max(1, Math.round(elapsed / 1000)) } : {}),
            });
        }
        add("rooms", rooms.size);
        add("players", [...rooms.values()].reduce((sum, room) => sum + room.seats, 0));
        add("joins", counts.joins, undefined, true);
        add("refusals", counts.refusals, "over_budget", true);
        counts.joins = counts.refusals = 0;
        for (const reason of CLOSES) {
            add("closes", closes[reason], reason, true);
            closes[reason] = 0;
        }
        let slowest = Infinity;
        for (const room of rooms.values()) {
            // A room created just before collection has not had time to tick yet.
            if (at - room.since >= 1000)
                slowest = Math.min(slowest, room.ticks * 1000 / (at - room.since));
            room.ticks = 0;
            room.since = at;
        }
        if (slowest !== Infinity) add("ticks_per_second", slowest);
        if (delay.count) {
            add("event_loop_delay_ms.p50", delay.percentile(50) / 1e6);
            add("event_loop_delay_ms.p95", delay.percentile(95) / 1e6);
            add("event_loop_delay_ms.max", delay.max / 1e6);
        }
        delay.reset();
        add("bytes_sent", Math.max(0, budget.bytes - bytes), undefined, true);
        bytes = budget.bytes;
        const nextCpu = process.cpuUsage();
        add("cpu_percent", ((nextCpu.user - cpu.user + nextCpu.system - cpu.system) / elapsed) / 10);
        cpu = nextCpu;
        add("rss_bytes", process.memoryUsage.rss());
        add("month_spend_usd", budget.dollars);
        add("month_limit_usd", budget.limit);
        add("uptime_seconds", process.uptime());
        return JSON.stringify({ series });
    }

    let pending: AbortController | undefined;
    let stopped = false;
    async function send() {
        const controller = new AbortController();
        pending = controller;
        const timeout = setTimeout(() => controller.abort(), DEADLINE_MS);
        try {
            const body = snapshot();
            budget.sent(body.length); // ASCII JSON; charge attempted intake payload like attempted game sends.
            const response = await post(`https://api.${site}/api/v2/series`, {
                method: "POST", redirect: "error", signal: controller.signal,
                headers: { "DD-API-KEY": key!, "Content-Type": "application/json" }, body,
            });
            // Do not read or log the response (including error bodies).
            await response.body?.cancel();
        } catch {
            // Drop this interval. Nothing is queued or retried, regardless of the failure.
        } finally {
            clearTimeout(timeout);
            if (pending === controller) pending = undefined;
        }
    }
    const cancel = repeat(() => { if (!pending && !stopped) void send(); });
    return {
        wrap(game: Game): Game {
            return {
                ...game,
                plugins: [...game.plugins, {
                    name: "CubesMetrics", dependencies: game.plugins, recovery: "stateless",
                    systems: [{
                        name: "count-tick",
                        group: "postFixed",
                        update(world) {
                            const room = rooms.get(world);
                            if (room) room.ticks++;
                        },
                    }],
                }],
                onCreate(world) {
                    rooms.set(world, { ticks: 0, since: now(), seats: 0 });
                    world.onDispose(() => { rooms.delete(world); });
                    game.onCreate?.(world);
                },
                onJoin(...args) {
                    game.onJoin?.(...args);
                    rooms.get(args[0])!.seats++;
                    if (args[4] !== undefined) counts.joins++;
                },
                onLeave(...args) {
                    rooms.get(args[0])!.seats--;
                    closes[closeReason(args[4])]++;
                    game.onLeave?.(...args);
                },
            };
        },
        refuseBudget() { counts.refusals++; },
        async finish() {
            if (stopped) return;
            stopped = true;
            cancel();
            pending?.abort();
            const final = send();
            delay.disable();
            await final;
        },
    };
}
