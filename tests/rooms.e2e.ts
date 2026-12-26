import { type ChildProcess, spawn } from "node:child_process";
import { pipelineWarnings } from "@dylanebert/shallot/testing";
import { expect, type Page, test } from "playwright/test";

test.use(pipelineWarnings);
test.use({ viewport: { width: 320, height: 180 } });

const servers: ChildProcess[] = [];
test.afterEach(() => {
    for (const server of servers.splice(0)) server.kill();
});
/** Starts the hosted server on a free port and returns its address. */
async function serve(...args: string[]) {
    const server = spawn("bun", ["server.ts", "--port", "0", "--host", "127.0.0.1", ...args], {
        cwd: `${import.meta.dirname}/..`,
        stdio: ["ignore", "pipe", "inherit"],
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

test("two pages that open the plain link share a public room", async ({ page, context }) => {
    const server = await serve();
    await visit(page, server);
    await visit(await context.newPage(), server);
    await expect.poll(() => publicRooms(server)).toMatchObject([{ clients: 2 }]);
});

/** Makes a private room and holds its first seat, as the friend who sends the link would. */
async function privateRoom(server: string): Promise<string> {
    const made = await fetch(`http://${server}/rooms`, { method: "POST" });
    const { code, creator } = await made.json();
    const seat = new WebSocket(`ws://${server}/?intent=join&code=${code}&creator=${creator}`);
    await new Promise((resolve, reject) => {
        // The first message follows admission, which ends the creator's hold on the first seat.
        seat.onmessage = resolve;
        seat.onclose = reject;
    });
    return code;
}

test("a room link enters that private room rather than a public one", async ({ page }) => {
    const server = await serve();
    const code = await privateRoom(server);
    await visit(page, server, code);
    await expect(page.locator("[data-shallot-loading]")).toHaveCount(0);
    expect(await publicRooms(server)).toEqual([]);
});
