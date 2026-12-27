import { expect, setDefaultTimeout, test } from "bun:test";
import { TIMEOUT } from "@dylanebert/shallot/testing";

setDefaultTimeout(TIMEOUT.node);

test("with every private code held, quick join still fills two rooms", async () => {
    const server = Bun.spawn(["bun", "server.ts", "--host", "127.0.0.1", "--port", "0"], {
        cwd: `${import.meta.dirname}/..`,
        stdout: "pipe",
    });
    const sockets: WebSocket[] = [];
    try {
        let output = "";
        for await (const chunk of server.stdout) {
            output += new TextDecoder().decode(chunk);
            if (output.includes("\n")) break;
        }
        const host = `127.0.0.1:${/localhost:(\d+)/.exec(output)![1]}`;
        const statuses: number[] = [];
        for (let i = 0; i < 5; i++)
            statuses.push((await fetch(`http://${host}/rooms`, { method: "POST" })).status);
        expect(statuses).toEqual([201, 201, 201, 503, 503]);

        const quickJoin = () =>
            new Promise<string | number>((resolve) => {
                const socket = new WebSocket(`ws://${host}/?intent=joinOrCreate`);
                sockets.push(socket);
                socket.onmessage = () => resolve("admitted");
                socket.onclose = ({ code }) => resolve(code);
            });
        const visitors: (string | number)[] = [];
        for (let i = 0; i < 9; i++) visitors.push(await quickJoin());
        expect(visitors).toEqual([...Array(8).fill("admitted"), 4004]);
        const rooms = await (await fetch(`http://${host}/rooms`)).json();
        expect(rooms).toMatchObject([{ clients: 4 }, { clients: 4 }]);
    } finally {
        for (const socket of sockets) socket.close();
        server.kill();
    }
});
