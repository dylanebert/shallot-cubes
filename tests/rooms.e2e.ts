import { type ChildProcess, spawn } from "node:child_process";
import { pipelineWarnings } from "@dylanebert/shallot/testing";
import { expect, type Page, test } from "playwright/test";

test.use(pipelineWarnings);
test.use({ viewport: { width: 320, height: 180 } });

// On a hosted failure, report the failing page's own long animation frames, not suite wall time.
test.beforeEach(async ({ page }) => {
    if (!process.env.CI) return;
    await page.addInitScript(() => {
        if (!PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) return;
        let count = 0;
        let max = 0;
        new PerformanceObserver((list) => {
            for (const { duration } of list.getEntries()) {
                count++;
                max = Math.max(max, duration);
            }
            document.documentElement.dataset.testLongFrames = `${count} over 50 ms; max ${Math.round(max)} ms`;
        }).observe({ type: "long-animation-frame", buffered: true });
    });
});
test.afterEach(async ({ page }, info) => {
    if (process.env.CI && info.status !== info.expectedStatus && !page.isClosed()) {
        const frames = await page.evaluate(() => document.documentElement?.dataset.testLongFrames);
        console.log(`${info.title}: ${frames ?? "no long animation frames recorded"}`);
    }
});

const servers: ChildProcess[] = [];
test.afterEach(() => {
    for (const server of servers.splice(0)) server.kill();
});
/** Starts the hosted server on a free port and returns its address. */
function serve(...args: string[]) {
    return startServer([], args);
}
async function startServer(bunArgs: string[], args: string[]) {
    const server = spawn("bun", [...bunArgs, "server.ts", "--host", "127.0.0.1", "--port", "0", ...args], {
        cwd: `${import.meta.dirname}/..`,
        stdio: ["pipe", "pipe", "inherit"],
    });
    servers.push(server);
    const port = await new Promise<string>((resolve, reject) => {
        let output = "";
        server.stdout!.on("data", (chunk: Buffer) => {
            output += chunk;
            const port = /ws:\/\/localhost:(\d+)/.exec(output)?.[1];
            if (port) resolve(port);
        });
        server.on("exit", (code) => reject(new Error(`Server exited ${code}: ${output}`)));
    });
    return `127.0.0.1:${port}`;
}
const visit = (page: Page, server: string, room = "") =>
    page.goto(`/?server=ws://${server}${room && `&room=${room}`}`);
const publicRooms = async (server: string): Promise<{ code: string; clients: number }[]> =>
    (await fetch(`http://${server}/rooms`)).json();

const title = (page: Page) => page.locator("#seats");
const notice = (page: Page) => page.locator("#notice");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** The code of the room the page is in, which its panel holds. */
async function roomOf(page: Page) {
    const code = page.locator("#room-code");
    await expect(code).toHaveText(/^[0-9A-Z]{10}$/);
    return (await code.textContent())!;
}
async function capture(page: Page, name: string) {
    const directory = process.env.CAPTURE_DIR;
    if (directory) await page.screenshot({ path: `${directory}/${name}.png` });
}
/** The open panel stays in the top third, clear of the reticle, stick and buttons. */
async function expectClear(page: Page) {
    const box = (await page.locator(".ec.controls").boundingBox())!;
    const { width, height } = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThan(height / 2 - 40);
}
test("RUM measures joining, meeting and leaving without a real SDK", async ({ page, context }) => {
    await context.addInitScript(() => {
        const actions: unknown[] = [];
        Object.assign(window, {
            roomActions: actions,
            DD_RUM: {
                onReady: (callback: () => void) => callback(),
                startFeatureOperation: (name: string, data: unknown) =>
                    actions.push(["start", name, data]),
                succeedFeatureOperation: (name: string, data: unknown) =>
                    actions.push(["succeed", name, data]),
                failFeatureOperation: (name: string, failure: string, data: unknown) =>
                    actions.push(["fail", name, failure, data]),
                addAction: (name: string, data: unknown) => actions.push([name, data]),
            },
        });
    });
    const server = await serve();
    await visit(page, server);
    await expect(title(page)).toHaveText("1/4");
    const other = await context.newPage();
    await visit(other, server);
    await expect(title(page)).toHaveText("2/4");
    await expect(title(other)).toHaveText("2/4");
    const actionsOf = (tab: Page) =>
        tab.evaluate(() => (window as unknown as { roomActions: unknown[] }).roomActions);
    const start = ["start", "join_room", expect.objectContaining({ context: { how: "quick" } })];
    const success = (people: number) => ["succeed", "join_room", expect.objectContaining({
        context: expect.objectContaining({ how: "quick", people }),
    })];
    expect(await actionsOf(other)).toEqual([
        start,
        success(2),
        ["room_met", { since_join_ms: expect.any(Number) }],
    ]);
    await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
        Reflect.deleteProperty(document, "visibilityState");
    });
    await title(page).click();
    await button(page, "Leave").click();
    await expect(notice(page)).toContainText("You left the room.");
    expect(await actionsOf(page)).toEqual([
        start,
        success(1),
        ["room_met", { since_join_ms: expect.any(Number) }],
        ["room_ended", expect.objectContaining({ why: "left", went_solo: 1, peak_people: 2, grabs: 0 })],
    ]);
    await other.evaluate(() => window.dispatchEvent(new Event("shallot:page-ending")));
    expect((await actionsOf(other)).at(-1)).toEqual([
        "room_ended",
        expect.objectContaining({ why: "page closed", went_solo: 0, peak_people: 2 }),
    ]);
    const refused = await context.newPage();
    await visit(refused, server, "ZZZZZZZZZZ");
    await expect(notice(refused)).toContainText("That room has closed.");
    expect(await actionsOf(refused)).toEqual([
        ["start", "join_room", expect.objectContaining({ context: { how: "code" } })],
        ["fail", "join_room", "error", expect.objectContaining({
            context: expect.objectContaining({ how: "code", why: "room closed", went_solo: 1 }),
        })],
    ]);
});

const SIZES = [
    { name: "desktop", use: { viewport: { width: 1280, height: 800 } } },
    { name: "phone", use: { viewport: { width: 390, height: 844 }, hasTouch: true } },
];

for (const { name, use } of SIZES)
    test.describe(name, () => {
        test.use(use);

        test("a public room counts a second seat and shows its panel", async ({ page }) => {
            const server = await serve();
            await visit(page, server);
            const code = await roomOf(page);
            await expect(title(page)).toHaveText("1/4");
            await capture(page, `${name}-room-one`);
            await holdSeat(`ws://${server}/?intent=joinOrCreate`);
            expect(await publicRooms(server)).toMatchObject([{ code, clients: 2 }]);
            await expect(title(page)).toHaveText("2/4");
            await capture(page, `${name}-room-two`);
            await title(page).click();
            await expect(button(page, "Copy link")).toBeVisible();
            await expect(page.locator("#private")).toBeHidden();
            await expectClear(page);
            await capture(page, `${name}-panel`);
        });

        test("a new private room is unlisted and fits on one row", async ({ page }) => {
            const server = await serve();
            await visit(page, server);
            const first = await roomOf(page);
            await title(page).click();
            await button(page, "New private room").click();
            await expect(page.locator("#room-code")).not.toHaveText(first);
            await roomOf(page);
            expect(await publicRooms(server)).toEqual([]);
            await expect(page.locator("#private")).toBeVisible();
            await capture(page, `${name}-private`);
            // Check the row with the longer copy confirmation label.
            await page.context().grantPermissions(["clipboard-write"]);
            await button(page, "Copy link").click();
            await expect(button(page, "Link copied")).toBeVisible();
            const row = page.locator("#here");
            expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
            const parts = [page.locator("#room-code"), page.locator("#private")];
            const [codeBox, privateBox] = await Promise.all(parts.map((el) => el.boundingBox()));
            expect(Math.abs(codeBox!.y - privateBox!.y)).toBeLessThan(6);
            await capture(page, `${name}-copied`);
        });

        test("Copy link puts the private room's invite URL on the clipboard", async ({
            page,
            context,
        }) => {
            await context.grantPermissions(["clipboard-read", "clipboard-write"]);
            const server = await serve();
            const { code } = await privateRoom(server);
            await visit(page, server, code);
            expect(await roomOf(page)).toBe(code);
            // Copy must use the current seat, not just copy the address bar.
            await page.evaluate(() => {
                const address = new URL(location.href);
                address.searchParams.delete("room");
                history.replaceState(null, "", address);
            });
            await title(page).click();
            await button(page, "Copy link").click();
            await expect(button(page, "Link copied")).toBeVisible();
            const invite = new URL("/", page.url());
            invite.searchParams.set("server", `ws://${server}`);
            invite.searchParams.set("room", code);
            expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(invite.href);
        });

        test("Leave releases the seat before rebuilding and offers its code to rejoin", async ({
            page,
        }) => {
            const server = await serve();
            const { code } = await privateRoom(server);
            const socket = page.waitForEvent("websocket", (ws) => new URL(ws.url()).host === server);
            await visit(page, server, code);
            expect(await roomOf(page)).toBe(code);
            const closed = (await socket).waitForEvent("close");
            await title(page).click();
            // Hold graphics startup so a fast adapter cannot hide a late panel update or seat release.
            await page.evaluate(() => {
                const gpu = navigator.gpu;
                const request = gpu.requestAdapter.bind(gpu);
                gpu.requestAdapter = async (options) => {
                    document.documentElement.dataset.soloBuild = "held";
                    await new Promise<void>((resolve) => {
                        document.addEventListener("resume-solo-build", () => resolve(), { once: true });
                    });
                    gpu.requestAdapter = request;
                    return request(options);
                };
            });
            await button(page, "Leave").click();
            await expect(page.locator("html")).toHaveAttribute("data-solo-build", "held");
            await expect(title(page)).toHaveText("solo");
            await expect(notice(page)).toContainText("You left the room.");
            await closed;
            await page.evaluate(() => document.dispatchEvent(new Event("resume-solo-build")));
            await expect(button(page, "Join")).toBeEnabled();
            await expectClear(page);
            await capture(page, `${name}-left`);
            // The code just left waits in the field.
            await button(page, "Join").click();
            expect(await roomOf(page)).toBe(code);
        });

        test("a lone visitor can reload a private room", async ({ page }) => {
            const server = await serve();
            const { code, seat } = await privateRoom(server);
            await visit(page, server, code);
            expect(await roomOf(page)).toBe(code);
            seat.close(4000);
            await expect(title(page)).toHaveText("1/4");
            await page.reload();
            expect(await roomOf(page)).toBe(code);
        });
    });

/** Holds a seat without starting a rendering client. */
async function holdSeat(url: string) {
    const seat = new WebSocket(url);
    await new Promise((resolve, reject) => {
        seat.onmessage = resolve;
        seat.onclose = reject;
    });
    return seat;
}

/** Makes a private room and holds its first seat. */
async function privateRoom(server: string) {
    const made = await fetch(`http://${server}/rooms`, { method: "POST" });
    const { code, creator } = await made.json();
    const seat = await holdSeat(`ws://${server}/?intent=join&code=${code}&creator=${creator}`);
    return { code, seat };
}
/** Holds the page's first request until the returned call, as a stopped Machine does. */
async function sleeping(page: Page) {
    let start = () => {};
    const started = new Promise<void>((resolve) => {
        start = resolve;
    });
    await page.route("**/rooms", async (route) => {
        await started;
        await route.continue();
    });
    return start;
}
/** Stops every server this test started, as a crash would. */
const crash = () => {
    for (const server of servers.splice(0)) server.kill("SIGKILL");
};

for (const { name, use } of SIZES)
    test.describe(name, () => {
        test.use(use);
        test("with every room taken the page plays solo, says so and can try again", async ({
            page,
        }) => {
            const server = await serve("--rooms", "1");
            const { seat } = await privateRoom(server);
            await visit(page, server);
            await expect(notice(page)).toContainText("Every room is full.");
            await expect(title(page)).toHaveText("solo");
            await expect(page.locator(".reticle")).toBeVisible();
            await expectClear(page);
            await capture(page, `${name}-full`);
            await button(page, "Try again").click();
            await expect(notice(page)).toContainText("Every room is full.");
            seat.close(4000);
            await button(page, "Try again").click();
            await roomOf(page);
        });
        test("a player who stops playing goes solo and rejoins only by a press", async ({
            page,
        }) => {
            const server = await serve("--idle-seconds", "3");
            await visit(page, server);
            await roomOf(page);
            await expect(notice(page)).toContainText("No input for 3 minutes.");
            await expect(title(page)).toHaveText("solo");
            await expect(page.locator(".reticle")).toBeVisible();
            await capture(page, `${name}-idle`);
            // Longer than the client extra's slowest retry.
            await page.waitForTimeout(1500);
            expect(await publicRooms(server)).toEqual([]);
            await button(page, "Rejoin").click();
            await roomOf(page);
        });
        test("a stopped server's start is waited out on the loading screen", async ({ page }) => {
            const server = await serve();
            const start = await sleeping(page);
            await visit(page, server);
            const loading = page.locator("[data-shallot-bootstrap]");
            await expect(loading).toHaveText("Joining…");
            await page.waitForTimeout(2000);
            await expect(loading).toBeVisible();
            await expect(page.locator(".ec.controls")).toBeHidden();
            await capture(page, `${name}-joining`);
            start();
            await expect(title(page)).toHaveText("1/4");
            await expect(notice(page)).toBeHidden();
        });
        test("a slower start leaves the page solo and never interrupts it", async ({ page }) => {
            const server = await serve();
            const start = await sleeping(page);
            await visit(page, server);
            await expect(title(page)).toHaveText("solo", { timeout: 9000 });
            await expect(notice(page)).toContainText("The server is still starting.");
            await capture(page, `${name}-still-starting`);
            const game = await page.locator(".reticle").elementHandle();
            start();
            await expect(notice(page)).toContainText("A room is ready.");
            await expect(title(page)).toHaveText("solo");
            // The overlay belongs to the World, so the same one means the same game.
            expect(await game!.evaluate((reticle) => reticle.isConnected)).toBe(true);
            expect(await publicRooms(server)).toEqual([]);
            await expectClear(page);
            await capture(page, `${name}-ready`);
            await button(page, "Join").and(page.locator("#retry")).click();
            await expect(title(page)).toHaveText("1/4");
        });
    });

test("at the budget the page goes solo, and the server stops and stays closed", async ({
    page,
}, info) => {
    process.env.SHALLOT_DATA_DIR = info.outputPath("data");
    try {
        const limit = "0.0005";
        const server = await startServer(["--preload", "./tests/budget-clock.ts"], ["--budget", limit]);
        const [first] = servers;
        const exit = new Promise((resolve) => first!.on("exit", resolve));
        await page.setViewportSize({ width: 390, height: 844 });
        await visit(page, server);
        await roomOf(page);
        first!.stdin!.end("spend\n");
        await expect(notice(page)).toContainText("Rooms are closed until next month.");
        await expect(title(page)).toHaveText("solo");
        await expect(page.locator("#create")).toBeEnabled();
        await capture(page, "over-budget");
        expect(await exit).toBe(0);
        await serve("--budget", limit, "--port", server.split(":")[1]!);
        await expect(page.locator("#retry")).toBeHidden();
        await page.reload();
        await expect(notice(page)).toContainText("Rooms are closed until next month.");
    } finally {
        delete process.env.SHALLOT_DATA_DIR;
    }
});

test("with no server the page plays solo until a press finds one", async ({ page }) => {
    const server = await serve();
    crash();
    await page.setViewportSize({ width: 1280, height: 800 });
    let asked = 0;
    page.on("request", (request) => {
        if (request.url().endsWith("/rooms")) asked++;
    });
    await visit(page, server);
    await expect(notice(page)).toContainText("The server didn't answer.", { timeout: 9000 });
    const before = asked;
    expect(before).toBeGreaterThan(5);
    await expect(page.locator(".reticle")).toBeVisible();
    await capture(page, "unreachable");
    // On Fly any request would start the Machine.
    await page.waitForTimeout(2000);
    expect(asked).toBe(before);
    await serve("--port", server.split(":")[1]!);
    await button(page, "Try again").click();
    await roomOf(page);
});

test("a server that first refuses and then drops the page is tried again", async ({ page }) => {
    const server = await serve();
    crash();
    let sockets = 0;
    await page.routeWebSocket(`ws://${server}/**`, (socket) => {
        if (sockets++ < 1) void socket.close();
        else socket.connectToServer();
    });
    const said: string[] = [];
    await page.exposeFunction("said", (text: string) => said.push(text));
    await page.addInitScript(() => {
        new MutationObserver(() => {
            const text = document.querySelector("#reason")?.textContent;
            if (text) (window as unknown as { said(text: string): void }).said(text);
        }).observe(document, { childList: true, subtree: true });
    });
    await visit(page, server);
    await page.waitForTimeout(1500);
    await expect(page.getByText("Joining…").first()).toBeVisible();
    await serve("--port", server.split(":")[1]!);
    await expect(title(page)).toHaveText("1/4");
    expect(sockets).toBe(2);
    expect(said).toEqual([]);
});

test("a captured mouse closes the panel, and a new notice says how to free it", async ({
    page,
}) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const server = await serve();
    const start = await sleeping(page);
    const locked = () => page.evaluate(() => document.pointerLockElement !== null);
    await visit(page, server);
    await expect(title(page)).toHaveText("solo", { timeout: 9000 });
    await title(page).click();
    await expect(button(page, "New private room")).toBeVisible();
    await page.mouse.click(640, 600);
    await expect.poll(locked).toBe(true);
    await expect(button(page, "New private room")).toBeHidden();
    await expect(page.locator("#escape")).toBeHidden();
    await capture(page, "captured");
    start();
    await expect(notice(page)).toContainText("A room is ready. Esc frees the mouse.");
    await expect(page.locator("#retry")).toBeDisabled();
    await capture(page, "captured-ready");
    await page.evaluate(() => document.exitPointerLock());
    await expect(page.locator("#escape")).toBeHidden();
    await page.locator("#retry").click();
    await expect(title(page)).toHaveText("1/4");
});

test("a server that stays away for 10 seconds leaves the page solo", async ({ page }) => {
    const server = await serve();
    await visit(page, server);
    await roomOf(page);
    crash();
    await expect(title(page)).toHaveText("joining");
    await expect(notice(page)).toContainText("The connection was lost.", { timeout: 15_000 });
    await expect(title(page)).toHaveText("solo");
    await expect(button(page, "Rejoin")).toBeEnabled();
});

test("a link to a closed room says so and offers another", async ({ page }) => {
    const server = await serve();
    await visit(page, server, "ABCDEFGHJK");
    await expect(title(page)).toHaveText("solo");
    await expect(notice(page)).toContainText("That room has closed.");
    await button(page, "Quick join").click();
    await roomOf(page);
    await expect(notice(page)).toBeHidden();
});
