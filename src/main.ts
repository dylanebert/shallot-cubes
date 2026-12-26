import { type App, type Loading, runApp, shallotDark } from "@dylanebert/shallot";
import { AppPlugin } from "./app";
import { hud } from "./hud";
import { mountPanel } from "./panel";
import {
    endpoint,
    hosted,
    Network,
    type Place,
    type ServerClose,
    solo,
    type Topology,
} from "./runtime";

/** Why the page plays solo, and the room its one press asks for. */
interface Notice {
    text: string;
    retry?: string;
    place?: Place;
}

const page = new URL(location.href);
const address = page.searchParams.get("server") ?? import.meta.env?.VITE_SHALLOT_SERVER;
const server = typeof address === "string" && address ? new URL(address, page) : undefined;
const bootstrap = document.querySelector<HTMLElement>("[data-shallot-bootstrap]") ?? undefined;

let app: App | undefined;
/** The hosted room this page is in, by what it asked for and the code it got. */
let room: { place: Place; code: string } | undefined;
let notice: Notice = { text: "" };
let title = "";
let busy = false;

const panel = server
    ? mountPanel({
          retry: () => press(() => enter(notice.place ?? {})),
          leave: () =>
              press(async () => {
                  panel?.offer(room?.code ?? "");
                  await playSolo({ text: "You left the room.", retry: "Quick join" });
              }),
          create: () => press(create),
          join: (code) => press(() => enter({ code })),
          link: () => roomLink(room?.code).href,
      })
    : undefined;

function show() {
    panel?.show({
        title,
        here: !!room,
        busy,
        notice: notice.text,
        retry: notice.retry,
    });
}

// One change of room at a time: a press waits for none and is dropped, a server's close waits its turn.
let turn: Promise<void> = Promise.resolve();
function next(step: () => Promise<void>) {
    turn = turn.then(async () => {
        busy = true;
        show();
        try {
            await step();
        } catch (error) {
            // Without a device nothing plays, and the loading screen already says so.
            console.error(error);
        }
        busy = false;
        show();
    });
}
function press(step: () => Promise<void>) {
    if (!busy) next(step);
}

function roomLink(code?: string) {
    const link = new URL(location.href);
    link.searchParams.delete("room");
    if (code) link.searchParams.set("room", code);
    return link;
}

/** Replaces the running game. A failed attempt at a room leaves no error on screen: solo follows. */
async function start(topology: Topology, attempt = false) {
    app?.dispose();
    app = undefined;
    const screen = shallotDark({ bootstrap });
    let hide: (() => void) | undefined;
    const loading: Loading = {
        ...screen,
        show() {
            hide = screen.show() ?? undefined;
            return hide;
        },
        error(error) {
            if (attempt && !app) hide?.();
            else screen.error?.(error);
        },
    };
    app = await runApp({
        plugins: [topology.plugin, AppPlugin],
        setup(world) {
            world.resource(Network).topology = topology;
        },
        ui: hud,
        loading,
    });
}

async function playSolo(because: Notice) {
    const alone = app && !room;
    room = undefined;
    if (!alone) await start(await solo());
    title = "Playing solo";
    notice = because;
    history.replaceState(null, "", roomLink());
}

/** The server's close in the visitor's words. */
function closed(error: ServerClose, place: Place): Notice {
    if (error.code === 1008 && place.code)
        return { text: "That room has closed.", retry: "Quick join" };
    if (error.code === 1013) return { text: "That room is full.", retry: "Try again", place };
    return { text: "The server didn't answer.", retry: "Try again", place };
}

async function enter(place: Place) {
    title = "Joining…";
    notice = { text: "" };
    show();
    // The room this page is in goes only once another is on its way.
    room = undefined;
    const again = { code: place.code };
    let failure: ServerClose | undefined;
    const joined = { place: again, code: "" };
    const arrived = () => {
        title = `Room ${joined.code}`;
        show();
    };
    const topology = hosted(server!, place, {
        room: (code) => {
            joined.code = code;
            if (room === joined) arrived();
        },
        close(error) {
            failure ??= error;
            if (room === joined)
                next(async () => {
                    // A press may have changed rooms while this waited.
                    if (room === joined) await playSolo(closed(error, again));
                });
        },
    });
    try {
        await start(topology, true);
    } catch (error) {
        failure ??= error as Error;
    }
    if (failure) {
        app?.dispose();
        app = undefined;
        return playSolo(closed(failure, again));
    }
    room = joined;
    arrived();
    history.replaceState(null, "", roomLink(place.code));
}

async function create() {
    const answer = await fetch(endpoint(server!, "/rooms"), { method: "POST" });
    if (answer.ok) return enter(await answer.json());
    notice = { text: "No private room is free." };
}

if (server) next(() => enter({ code: page.searchParams.get("room") ?? undefined }));
else next(async () => playSolo({ text: "" }));
