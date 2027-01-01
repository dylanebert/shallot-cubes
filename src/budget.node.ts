import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiagnosticsStore } from "@dylanebert/shallot";
import { TIMEOUT } from "@dylanebert/shallot/testing";
import { seededRooms } from "../tests/rooms";
import { openBudget, withBudget } from "./budget";
import { BUDGET_CLOSE, HOSTED, OVER_BUDGET } from "./hosted";

setDefaultTimeout(TIMEOUT.node);
const HOUR = 3_600_000;
/** Counts an hour as the server's clock would. */
function runHour(budget: { tick(): void }, advance: (ms: number) => void) {
    for (let minute = 0; minute < 60; minute++) {
        advance(HOUR / 60);
        budget.tick();
    }
}
const START = Date.UTC(2026, 11, 26);

function withDirectory(run: (directory: string) => void) {
    const directory = mkdtempSync(join(tmpdir(), "cubes-budget-"));
    try {
        run(directory);
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

test("running time and sent bytes add up at Fly's prices and reach the limit", () => {
    let time = START;
    const budget = openBudget({ limit: 0.0858, now: () => time });
    runHour(budget, (ms) => (time += ms));
    expect(budget.dollars).toBeCloseTo(0.0458, 4);
    budget.sent(0.99e9);
    expect(budget.spent).toBe(false);
    budget.sent(0.02e9);
    expect(budget.dollars).toBeCloseTo(0.0862, 3);
    expect(budget.spent).toBe(true);
});

test("a new month in UTC starts again, and a clock that steps back does not", () => {
    let time = Date.UTC(2026, 11, 31, 22);
    const budget = openBudget({ limit: 0.05, now: () => time });
    budget.sent(1.5e9);
    time = Date.UTC(2026, 11, 31, 23, 59, 59);
    budget.tick();
    expect(budget.spent).toBe(true);
    time = 0;
    budget.tick();
    expect(budget.spent).toBe(true);
    time = Date.UTC(2027, 0, 1);
    budget.tick();
    expect(budget.spent).toBe(false);
    budget.sent(10);
    expect(budget.bytes).toBe(1.5e9 + 10);
});

test("a crash loses under a minute, and a restart does not count the time between", () => {
    withDirectory((directory) => {
        let time = START;
        const open = () => openBudget({ directory, limit: 5, now: () => time });
        const crashed = open();
        crashed.sent(1e9);
        crashed.save();
        for (let second = 0; second < 1000; second++) {
            time += 1000;
            crashed.tick();
        }
        const before = crashed.dollars;
        time += 10 * HOUR;
        const again = open();
        expect(again.bytes).toBe(0);
        const minute = 60 * (33 / 720 / 3600);
        expect(again.dollars).toBeGreaterThan(before - minute);
        expect(again.dollars).toBeLessThanOrEqual(before);
    });
});

test("a clock that steps back does not stop the record being kept", () => {
    withDirectory((directory) => {
        let time = START;
        const budget = openBudget({ directory, limit: 5, now: () => time });
        const kept = () => JSON.parse(readFileSync(join(directory, "spend.json"), "utf8")).seconds;
        time -= 10 * HOUR;
        for (let second = 0; second < 100; second++) {
            time += 1000;
            budget.tick();
        }
        expect(kept()).toBeGreaterThan(60);
    });
});

test("an unreadable record stops the server rather than forgiving the month", () => {
    withDirectory((directory) => {
        openBudget({ directory, limit: 5 }).save();
        const file = join(directory, "spend.json");
        writeFileSync(file, readFileSync(file, "utf8").slice(0, 10));
        expect(() => openBudget({ directory, limit: 5 })).toThrow();
    });
});

test("the last cent closes every seat with its reason and admits no one after", async () => {
    let time = START;
    const budget = openBudget({ limit: 0.01, now: () => time });
    const rooms = await seededRooms(withBudget(HOSTED, budget));
    try {
        const players = [await rooms.join(), await rooms.join()];
        rooms.step(10);
        expect(players.flatMap(({ closes }) => closes)).toEqual([]);
        runHour(budget, (ms) => (time += ms));
        rooms.step(2);
        await Promise.resolve();
        for (const player of players) {
            expect(player.closes).toMatchObject([{ code: BUDGET_CLOSE, reason: OVER_BUDGET }]);
            expect(player.resume()).toBe(false);
        }
        expect(rooms.host.list()).toEqual([]);
        await expect(rooms.join()).rejects.toThrow();
    } finally {
        rooms.dispose();
    }
});

test("every byte sent to a player is counted, across a dropped and resumed connection", async () => {
    let sent = 0;
    const budget = { ...openBudget({ limit: 5 }), sent: (bytes: number) => (sent += bytes) };
    const rooms = await seededRooms(withBudget(HOSTED, budget));
    try {
        const player = await rooms.join();
        const delivered = () =>
            player.world.resource(DiagnosticsStore).get("network/bytes_received")!.value()!;
        const grow = (ticks: number) => {
            const from = [sent, delivered()];
            rooms.step(ticks);
            return [sent - from[0]!, delivered() - from[1]!];
        };
        const [first, firstDelivered] = grow(60);
        expect(first).toBeGreaterThan(1000);
        expect(first).toBe(firstDelivered!);
        player.cut();
        rooms.step(5);
        expect(player.resume()).toBe(true);
        rooms.step(5);
        const [second, secondDelivered] = grow(60);
        expect(second).toBeGreaterThan(1000);
        expect(second).toBe(secondDelivered!);
    } finally {
        rooms.dispose();
    }
});
