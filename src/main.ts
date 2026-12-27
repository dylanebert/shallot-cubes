import { type App, DiagnosticsStore, type Loading, runApp, shallotDark } from "@dylanebert/shallot";
import { SERVER_FULL_CLOSE_CODE } from "@dylanebert/shallot/multiplayer";
import { AppPlugin } from "./app";
import { GrabHand, HeldCube } from "./cubes";
import { HOSTED, IDLE, IDLE_MS, OVER_BUDGET, RECONNECT_MS } from "./hosted";
import { hud } from "./hud";
import { ClientSession, players, scene } from "./network";
import { mountPanel } from "./panel";
import { type EndReason, type JoinMethod, type Rum, roomRum } from "./room-rum";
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
/** Between tries while a visitor is held. */
const RETRY_MS = 500;

/** Why the page plays solo, and the one press it offers. */
interface Notice {
    text: string;
    reason?: EndReason;
    retry?: string;
    /** What the press does; a quick join if omitted. */
    then?: () => Promise<void>;
}

const page = new URL(location.href);
const address = page.searchParams.get("server") ?? import.meta.env?.VITE_SHALLOT_SERVER;
const server = typeof address === "string" && address ? new URL(address, page) : undefined;
const bootstrap = document.querySelector<HTMLElement>("[data-shallot-bootstrap]") ?? undefined;

let app: App | undefined;
/** The hosted room this page is in. */
let room: { code: string; hidden: boolean } | undefined;
let notice: Notice = { text: "" };
/** The panel's value: people of seats, or that there is no room to count. */
let seats = "";
let busy = false;
const sdk = () => (window as Window & { DD_RUM?: Rum }).DD_RUM;
const rum = roomRum(sdk, HOLD_MS, RECONNECT_MS);
function endRoom(why: EndReason, wentSolo: boolean) {
    if (!sdk()) return;
    const history = room && app?.world.resource(DiagnosticsStore).get("network/round_trip");
    rum.ended(why, wentSolo, history ? Array.from(history.measurements(), ({ value }) => value) : []);
}
// The site signals this before the SDK's unload flush. Hiding a tab does not end a room.
if (sdk())
    window.addEventListener("shallot:page-ending", () => {
        rum.failed("page closed", false);
        if (room) endRoom("page closed", false);
    });

const panel = server
    ? mountPanel({
          retry: () => press(notice.then ?? (() => join({}))),
          leave: () =>
              press(async () => {
                  panel?.offer(room?.code ?? "");
                  await playSolo({ text: "You left the room.", reason: "left", retry: "Quick join" });
              }),
          create: () => press(create),
          join: (code) => press(() => join({ code })),
          link: () => roomLink(room?.code).href,
      })
    : undefined;

function show() {
    // Until there is a game, the loading screen speaks.
    if (!app) return;
    panel?.show({
        seats,
        code: room?.code,
        hidden: room?.hidden,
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
            if (attempt && !app) {
                // The wait goes on, for another try or a solo game.
                if (bootstrap) document.body.append(bootstrap);
                hide?.();
            } else screen.error?.(error);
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
    if (because.reason) {
        // If a stay also ends, that event accounts for this solo transition.
        rum.failed(because.reason, !room);
        if (room) endRoom(because.reason, true);
    }
    room = undefined;
    seats = "solo";
    notice = because;
    history.replaceState(null, "", roomLink());
    show();
    if (!alone) {
        // Disposal tells the server we left. Do not hold the seat during the solo build.
        app?.dispose();
        app = undefined;
        await start(await solo());
    }
}

/** The server's close in the visitor's words, or undefined if it gave no reason. */
function closed({ code, reason }: ServerClose, place: Place): Notice | undefined {
    const then = () => join(place);
    if (reason === IDLE)
        return {
            text: `No input for ${IDLE_MS / 60_000} minutes.`,
            reason: "idle",
            retry: "Rejoin",
            then: () => join(place, "rejoin"),
        };
    if (reason === OVER_BUDGET)
        return { text: "Rooms are closed until next month.", reason: "over budget" };
    if (code === SERVER_FULL_CLOSE_CODE)
        return { text: "Every room is full.", reason: "full", retry: "Try again", then };
    if (code === 1013)
        return { text: "That room is full.", reason: "room full", retry: "Try again", then };
    if (code === 1008 && place.code)
        return { text: "That room has closed.", reason: "room closed", retry: "Quick join" };
}

const after = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const silent = (then: () => Promise<void>): Notice => ({
    text: "The server didn't answer.",
    reason: "no answer",
    retry: "Try again",
    then,
});

/** Starts the server if it is stopped and resolves to its public rooms once it answers. At
 * `deadline` it resolves undefined with a solo game running, which nothing interrupts: an answer
 * still on its way only offers `then`. Nothing asks again unpressed, since Fly starts a stopped
 * Machine for any request. */
async function wake(
    then: () => Promise<void>,
    deadline: number,
): Promise<{ code: string }[] | undefined> {
    seats = "joining";
    notice = { text: "" };
    show();
    // Any request starts a stopped Machine, and its answer says the socket will open at once.
    const ask = async (): Promise<{ code: string }[] | undefined> => {
        const rooms = await fetch(endpoint(server!, "/rooms"), {
            signal: AbortSignal.timeout(ANSWER_MS),
        }).then(
            (answer) => (answer.ok ? answer.json() : undefined),
            () => undefined,
        );
        if (rooms || performance.now() + RETRY_MS >= deadline) return rooms;
        await after(RETRY_MS);
        return ask();
    };
    const answer = ask();
    const rooms = await Promise.race([
        answer.then((rooms) => rooms ?? "silent"),
        after(deadline - performance.now()),
    ]);
    if (rooms === "silent") await playSolo(silent(then));
    else if (rooms) return rooms;
    if (rooms) return;
    const waiting: Notice = { text: "The server is still starting.", reason: "no answer" };
    await playSolo(waiting);
    void answer.then((rooms) => {
        // The visitor may have pressed something else since.
        if (notice !== waiting) return;
        notice = rooms ? { text: "A room is ready.", retry: "Join", then } : silent(then);
        show();
    });
}

function join(
    place: Place,
    how: JoinMethod = place.code ? "code" : "quick",
    started = performance.now(),
) {
    if (sdk()) rum.start(how, started);
    return enter(place, how);
}

async function enter(place: Place, how: JoinMethod, deadline = performance.now() + HOLD_MS): Promise<void> {
    const retry = () => join(place, how);
    const rooms = await wake(retry, deadline);
    if (!rooms) return;
    const again = { code: place.code };
    let failure: ServerClose | undefined;
    let seatedAt: number | undefined;
    let dropped: { at: number; confirmed: number } | undefined;
    const joined = {
        code: "",
        // The server lists every public room, so a code it does not list is private.
        hidden: !!place.code && !rooms.some(({ code }) => code === place.code),
    };
    let settle = () => {};
    const settled = new Promise<void>((resolve) => {
        settle = resolve;
    });
    const confirmed = () =>
        app?.world.resource(ClientSession).client?.prediction.receiver.confirmed ?? -1;
    const present = () => {
        const world = app!.world;
        const people = players(world);
        if (sdk()) {
            const slot = world.resource(ClientSession).client?.slot ?? -1;
            const hand = scene(world).players[slot]?.player;
            let grab: number | undefined;
            if (hand !== undefined) {
                const held = world.storage(HeldCube);
                for (const cube of world.query([HeldCube])) {
                    if (held.seat.get(cube) !== slot + 1) continue;
                    // The consumed press identifies a grab across prediction replays.
                    grab = world.get(hand, GrabHand)?.consumed;
                    break;
                }
            }
            // Prediction reconciles only the latest confirmation in a frame. The paired
            // diagnostics report translation and rotation for that same reconciliation.
            const diagnostics = world.resource(DiagnosticsStore);
            const corrected = (diagnostics.get("network/correction_translation")?.value() ?? 0) > 0 ||
                (diagnostics.get("network/correction_rotation")?.value() ?? 0) > 0;
            rum.observe(people, grab, corrected ? confirmed() : undefined);
        }
        // Before the first image the room looks empty.
        const now = people ? `${people}/${HOSTED.maxClients}` : seats;
        if (now === seats) return;
        seats = now;
        show();
    };
    const ended = (error: ServerClose) => {
        failure ??= error;
        settle();
        if (room === joined)
            next(async () => {
                // A press may have changed rooms while this waited.
                if (room !== joined) return;
                await playSolo(closed(error, again) ?? {
                    text: "The connection was lost.",
                    reason: "lost",
                    retry: "Rejoin",
                    then: () => join(again, "rejoin"),
                });
            });
    };
    const patience = Math.max(2000, deadline - performance.now());
    const topology = hosted(server!, place, patience, {
        room: (code) => {
            seatedAt ??= performance.now();
            joined.code = code;
            settle();
        },
        close: ended,
        retry(delay, retry) {
            dropped ??= { at: performance.now(), confirmed: confirmed() };
            // The server holds the seat no longer than this, so another try would find it gone.
            if (performance.now() - dropped.at > RECONNECT_MS) {
                ended(new Error("The server stayed unreachable"));
                return () => {};
            }
            seats = "joining";
            show();
            const timer = setTimeout(retry, delay);
            return () => clearTimeout(timer);
        },
    });
    if (room) endRoom("left", false);
    room = undefined;
    try {
        await start(topology, true);
        // An open socket is not yet a seat.
        await Promise.race([settled, after(Math.max(1000, deadline - performance.now()))]);
    } catch (error) {
        failure ??= error as Error;
    }
    if (failure || !joined.code || !app) {
        if (app && bootstrap) document.body.append(bootstrap);
        (app as App | undefined)?.dispose();
        app = undefined;
        const refusal = failure && closed(failure, again);
        if (refusal) return playSolo(refusal);
        if (performance.now() + RETRY_MS >= deadline) return playSolo(silent(retry));
        await after(RETRY_MS);
        return enter(place, how, deadline);
    }
    app.world.addSystem({
        name: "show-players",
        group: "simulation",
        update() {
            if (dropped && confirmed() <= dropped.confirmed) return;
            dropped = undefined;
            present();
        },
    });
    room = joined;
    rum.joined(seatedAt);
    notice = { text: "" };
    present();
    history.replaceState(null, "", roomLink(place.code));
}

async function create(): Promise<void> {
    const started = performance.now();
    if (sdk()) rum.start("private made", started);
    const alone = !room;
    if (alone && !(await wake(create, started + HOLD_MS))) return;
    const made = await fetch(endpoint(server!, "/rooms"), {
        method: "POST",
        signal: AbortSignal.timeout(ANSWER_MS),
    }).catch(() => undefined);
    if (made?.ok) return enter(await made.json(), "private made");
    // Whatever this page was playing goes on.
    if (alone) seats = "solo";
    rum.failed(made ? "full" : "no answer", alone);
    notice = { text: made ? "No private room is free." : "The server didn't answer." };
}

if (server && bootstrap) bootstrap.textContent = "Joining…";
if (server)
    next(() => join({ code: page.searchParams.get("room") ?? undefined }, undefined, 0));
else next(async () => playSolo({ text: "" }));
