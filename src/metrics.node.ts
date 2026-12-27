import { expect, test } from "bun:test";
import { World } from "@dylanebert/shallot";
import type { ClientId, Connection } from "@dylanebert/shallot/multiplayer";
import { openBudget } from "./budget";
import { BUDGET_CLOSE, HOSTED, IDLE_CLOSE } from "./hosted";
import { startMetrics } from "./metrics";

const env = { DD_API_KEY: "fake", FLY_REGION: "iad", FLY_APP_NAME: "cubes", SHALLOT_VERSION: "a".repeat(40) };

function fakeClock() {
    let run: (() => void) | undefined;
    let at = 0;
    return {
        now: () => at,
        wall: () => 1_800_000_000_000 + at,
        repeat(callback: () => void) {
            run = callback;
            return () => { run = undefined; };
        },
        advance(ms: number) { at += ms; run?.(); },
    };
}

test("without a key the metrics clock and post never start", () => {
    expect(startMetrics(openBudget({ limit: 5 }), {
        env: {},
        repeat() { throw new Error("unexpected timer"); },
        async post() { throw new Error("unexpected post"); },
    })).toBeUndefined();
});

test("collects aggregate capacity, outcome counts and the slowest active room", async () => {
    const clock = fakeClock();
    const budget = openBudget({ limit: 5, now: clock.wall });
    const bodies: string[] = [];
    const requests: { url: string; init: RequestInit }[] = [];
    const metrics = startMetrics(budget, {
        ...clock, env: { ...env, DD_SITE: "datadoghq.eu" },
        async post(url, init) {
            requests.push({ url, init });
            bodies.push(String(init.body));
            return new Response(null, { status: 202 });
        },
    })!;
    const game = metrics.wrap({ ...HOSTED, onCreate: undefined, onJoin: undefined, onLeave: undefined });
    const a = new World();
    const b = new World();
    const c = new World();
    const transport: Connection = { closed: false, close() {}, send() {}, receive: () => [] };
    const tick = game.plugins.at(-1)!.systems![0]!.update!;
    const client = 1 as ClientId;
    try {
        for (const room of [a, b, c]) game.onCreate!(room);
        game.onJoin!(a, 1, transport, client, "never-send-player-id");
        game.onJoin!(b, 1, transport, client, "never-send-player-id");
        game.onJoin!(b, 2, transport, client); // Bot occupies a seat but is not a visitor join.
        for (const code of [IDLE_CLOSE, BUDGET_CLOSE, 4000, 1001, 1006, 1003, undefined]) {
            game.onJoin!(a, 3, transport, client);
            game.onLeave!(a, 3, client, undefined, code);
        }
        metrics.refuseBudget();
        budget.sent(123);
        c.dispose();
        for (let i = 0; i < 600; i++) tick(a);
        for (let i = 0; i < 575; i++) tick(b);
        clock.advance(10_000);
        expect(requests[0]!.url).toBe("https://api.datadoghq.eu/api/v2/series");
        expect(new Headers(requests[0]!.init.headers).get("DD-API-KEY")).toBe("fake");
        expect(requests[0]!.init.redirect).toBe("error");
        const raw = bodies[0]!;
        expect(raw).not.toContain("never-send-player-id");
        expect(raw).not.toContain("fake");
        const { series } = JSON.parse(raw);
        const get = (name: string, reason?: string) => series.find((s: { metric: string; tags: string[] }) =>
            s.metric === `shallot.cubes.${name}` && (!reason || s.tags.includes(`reason:${reason}`)));
        expect(get("rooms")).toEqual({
            metric: "shallot.cubes.rooms", type: 3, points: [{ timestamp: 1_800_000_010, value: 2 }],
            tags: ["service:shallot-cubes", "env:prod", `version:${"a".repeat(40)}`, "region:iad"],
        });
        expect(get("players").points[0].value).toBe(3);
        expect(get("ticks_per_second").points[0].value).toBe(57.5);
        expect(get("bytes_sent")).toMatchObject({ type: 1, interval: 10, points: [{ value: 123 }] });
        expect(get("joins").points[0].value).toBe(2);
        expect(get("refusals", "over_budget").points[0].value).toBe(1);
        expect(["idle", "over_budget", "left", "lost", "other"].map((reason) =>
            get("closes", reason).points[0].value)).toEqual([1, 1, 2, 1, 2]);
        expect(get("month_limit_usd").points[0].value).toBe(5);
        expect(budget.bytes).toBe(123 + raw.length);
    } finally {
        a.dispose();
        b.dispose();
        await metrics.finish();
    }
    clock.advance(10_000);
    await metrics.finish();
    expect(bodies).toHaveLength(2);
});

test("a refused or failed post is dropped; a stalled post is not queued and shutdown is bounded", async () => {
    const clock = fakeClock();
    const calls: AbortSignal[] = [];
    let active = 0;
    let peak = 0;
    const metrics = startMetrics(openBudget({ limit: 5 }), {
        ...clock, env,
        async post(_url, init) {
            calls.push(init.signal!);
            if (calls.length === 1) return new Response("refused", { status: 403 });
            if (calls.length === 2) throw new Error("fake network error");
            active++;
            peak = Math.max(peak, active);
            return new Promise((_, reject) => {
                init.signal!.addEventListener("abort", () => { active--; reject(); }, { once: true });
            });
        },
    })!;
    try {
        for (let i = 0; i < 3; i++) {
            clock.advance(10_000);
            await Bun.sleep(0);
            expect(calls).toHaveLength(i + 1);
        }
        for (let i = 0; i < 1000; i++) clock.advance(10_000);
        expect(calls).toHaveLength(3);
    } finally {
        const start = performance.now();
        await metrics.finish();
        expect(performance.now() - start).toBeLessThan(2_000);
    }
    expect(calls).toHaveLength(4);
    expect(calls.slice(2).every((signal) => signal.aborted)).toBe(true);
    expect(peak).toBe(1);
    expect(active).toBe(0);
});
