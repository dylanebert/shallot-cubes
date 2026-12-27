import { expect, test } from "bun:test";
import { type Rum, roomRum } from "./room-rum";

test("an attempt succeeds once, followed by one meeting and the stay's final totals", () => {
    let time = 400;
    const events: unknown[] = [];
    const ready: (() => void)[] = [];
    const sdk: Rum = {
        onReady: (callback) => ready.push(callback),
        startFeatureOperation: (...args) => events.push(["start", ...args]),
        succeedFeatureOperation: (...args) => events.push(["succeed", ...args]),
        addAction: (...args) => events.push(args),
    };
    const rum = roomRum(() => sdk, 6000, () => time);
    rum.start("private made", time);
    time = 6500;
    rum.joined();
    rum.observe(0);
    rum.observe(1);
    time += 500;
    rum.observe(2, 1, 8);
    rum.observe(1, 1, 8);
    rum.observe(3, 2, 9);
    time += 1500;
    rum.ended("left", true, [18, 9, 12, 10]);
    rum.start("rejoin", time - 10);
    rum.joined();
    rum.observe(2);
    expect(events).toEqual([]);
    for (const callback of ready) callback();
    const first = `${performance.timeOrigin}:1`;
    const second = `${performance.timeOrigin}:2`;
    expect(events).toEqual([
        ["start", "join_room", { operationKey: first, context: { how: "private made" } }],
        ["succeed", "join_room", { operationKey: first, context: {
            wait_ms: 6100, how: "private made", people: 1, passed_hold: 1,
        } }],
        ["room_met", { since_join_ms: 500 }],
        ["room_ended", {
            why: "left", went_solo: 1, seconds: 2, peak_people: 3, grabs: 2,
            prediction_corrections: 2, median_rtt_ms: 11, worst_rtt_ms: 18,
        }],
        ["start", "join_room", { operationKey: second, context: { how: "rejoin" } }],
        ["succeed", "join_room", { operationKey: second, context: {
            wait_ms: 10, how: "rejoin", people: 2, passed_hold: 0,
        } }],
        ["room_met", { since_join_ms: 0 }],
    ]);
});

test("a refusal fails the attempt; closing while waiting abandons it; neither ends a stay", () => {
    const events: unknown[] = [];
    const rum = roomRum(() => ({
        onReady: (callback) => callback(),
        failFeatureOperation: (...args) => events.push(args),
        addAction: (...args) => events.push(args),
    }), 6000, () => 20);
    rum.start("code", 10);
    rum.failed("room full", true);
    rum.ended("room full", true);
    rum.start("quick", 0);
    rum.failed("page closed", false);
    rum.ended("page closed", false);
    expect(events).toEqual([
        ["join_room", "error", { operationKey: expect.any(String), context: {
            wait_ms: 10, how: "code", passed_hold: 0, why: "room full", went_solo: 1,
        } }],
        ["join_room", "abandoned", { operationKey: expect.any(String), context: {
            wait_ms: 20, how: "quick", passed_hold: 0, why: "page closed", went_solo: 0,
        } }],
    ]);
});

test("missing or failing SDK never interrupts the game", () => {
    for (const sdk of [() => undefined, () => ({
        onReady(callback: () => void) { callback(); throw new Error("onReady"); },
        startFeatureOperation() { throw new Error("startFeatureOperation"); },
        addAction() { throw new Error("addAction"); },
    })]) {
        const rum = roomRum(sdk, 6000, () => 20);
        expect(() => {
            rum.start("quick", 10);
            rum.joined();
            rum.observe(2);
            rum.ended("lost", true);
        }).not.toThrow();
    }
});
