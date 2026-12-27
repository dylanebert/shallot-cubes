import { type App, type Loading, runApp, shallotDark } from "@dylanebert/shallot";
import { SERVER_FULL_CLOSE_CODE } from "@dylanebert/shallot/multiplayer";
import { AppPlugin } from "./app";
import { IDLE, IDLE_MS, OVER_BUDGET, RECONNECT_MS } from "./hosted";
import { hud } from "./hud";
import { ClientSession, company } from "./network";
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

/** How long a visitor is held for the server before a solo game starts. Fly gives a stopped
 * Machine's start as "about 2 seconds or more"; this is three times that. */
const HOLD_MS = 6000;
/** How long the server has to answer at all. */
const ANSWER_MS = 20_000;

/** Why the page plays solo, and the one press it offers. */
interface Notice {
    text: string;
    retry?: string;
    /** What the press does; a quick join if omitted. */
    then?: () => Promise<void>;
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
          retry: () => press(notice.then ?? (() => enter({}))),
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
    // Until there is a game, the loading screen speaks.
    if (!app) return;
    panel?.show({
        title,
        code: room?.code,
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
function closed({ code, reason }: ServerClose, place: Place, admitted: boolean): Notice {
    const then = () => enter(place);
    if (reason === IDLE)
        return { text: `No input for ${IDLE_MS / 60_000} minutes.`, retry: "Rejoin", then };
    if (reason === OVER_BUDGET)
        return { text: "Rooms are closed until next month.", retry: "Try again", then };
    if (admitted) return { text: "The connection was lost.", retry: "Rejoin", then };
    if (code === SERVER_FULL_CLOSE_CODE)
        return { text: "Every room is full.", retry: "Try again", then };
    if (code === 1013) return { text: "That room is full.", retry: "Try again", then };
    if (code === 1008 && place.code)
        return { text: "That room has closed.", retry: "Quick join" };
    return { text: "The server didn't answer.", retry: "Try again", then };
}

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Starts the server if it is stopped and resolves true once it answers. Past the hold it resolves
 * false with a solo game running, which nothing interrupts: a late answer only offers `then`. */
async function wake(then: () => Promise<void>): Promise<boolean> {
    title = "Joining…";
    notice = { text: "" };
    show();
    // Any request starts a stopped Machine, and its answer says the socket will open at once.
    const answer = fetch(endpoint(server!, "/rooms"), {
        signal: AbortSignal.timeout(ANSWER_MS),
    }).then(
        ({ ok }) => ok,
        () => false,
    );
    const silent = { text: "The server didn't answer.", retry: "Try again", then };
    const awake = await Promise.race([answer, after(HOLD_MS)]);
    if (awake) return true;
    if (awake === false) {
        await playSolo(silent);
        return false;
    }
    const waiting: Notice = { text: "The server is still starting." };
    await playSolo(waiting);
    void answer.then((ok) => {
        // The visitor may have pressed something else since.
        if (notice !== waiting) return;
        notice = ok ? { text: "A room is ready.", retry: "Join", then } : silent;
        show();
    });
    return false;
}

async function enter(place: Place): Promise<void> {
    if (!(await wake(() => enter(place)))) return;
    const again = { code: place.code };
    let failure: ServerClose | undefined;
    let dropped: { at: number; confirmed: number } | undefined;
    const joined = { place: again, code: "" };
    const confirmed = () =>
        app?.world.resource(ClientSession).client?.prediction.receiver.confirmed ?? -1;
    const present = () => {
        const { people, bots } = company(app!.world);
        // Before the first image the room looks empty.
        const now =
            people > 1 ? `${people} playing` : bots ? "Playing with a bot" : people ? "In a room" : title;
        if (now === title) return;
        title = now;
        show();
    };
    const ended = (error: ServerClose) => {
        failure ??= error;
        if (room === joined)
            next(async () => {
                // A press may have changed rooms while this waited.
                if (room === joined) await playSolo(closed(error, again, true));
            });
    };
    const topology = hosted(server!, place, {
        room: (code) => {
            joined.code = code;
            if (room === joined) show();
        },
        close: ended,
        retry(delay, retry) {
            dropped ??= { at: performance.now(), confirmed: confirmed() };
            // The server holds the seat no longer than this, so another try would find it gone.
            if (performance.now() - dropped.at > RECONNECT_MS) {
                ended(new Error("The server stayed unreachable"));
                return () => {};
            }
            title = "Reconnecting…";
            show();
            const timer = setTimeout(retry, delay);
            return () => clearTimeout(timer);
        },
    });
    room = undefined;
    try {
        await start(topology, true);
    } catch (error) {
        failure ??= error as Error;
    }
    if (failure || !app) {
        app?.dispose();
        app = undefined;
        return playSolo(closed(failure ?? new Error(), again, false));
    }
    app.world.addSystem({
        name: "show-company",
        group: "simulation",
        update() {
            if (dropped && confirmed() <= dropped.confirmed) return;
            dropped = undefined;
            present();
        },
    });
    room = joined;
    notice = { text: "" };
    present();
    history.replaceState(null, "", roomLink(place.code));
}

async function create(): Promise<void> {
    const alone = !room;
    if (alone && !(await wake(create))) return;
    const made = await fetch(endpoint(server!, "/rooms"), {
        method: "POST",
        signal: AbortSignal.timeout(ANSWER_MS),
    }).catch(() => undefined);
    if (made?.ok) return enter(await made.json());
    // Whatever this page was playing goes on.
    if (alone) title = "Playing solo";
    notice = { text: made ? "No private room is free." : "The server didn't answer." };
}

if (server && bootstrap) bootstrap.textContent = "Joining…";
if (server) next(() => enter({ code: page.searchParams.get("room") ?? undefined }));
else next(async () => playSolo({ text: "" }));
