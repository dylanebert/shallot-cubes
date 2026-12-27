import type { Game } from "@dylanebert/shallot/multiplayer";
import { GAME } from "./network";

/** The game as the hosted server and its pages agree on it: a dropped seat is held for 10 seconds. */
export const RECONNECT_MS = 10_000;
export const HOSTED: Game = { ...GAME, reconnectMs: RECONNECT_MS };
/** Rooms one performance-1x core is budgeted for. */
export const MAX_ROOMS = 5;
/** The rest stay for quick join, since anyone can hold a private room by asking for one. */
export const MAX_PRIVATE_ROOMS = 3;

/** The server's final close of a seat; its reason is one of the two below. Shallot never retries one. */
export const SEAT_CLOSED = 4010;
export const IDLE = "idle";
export const OVER_BUDGET = "over-budget";
/** A player without input this long gives up the seat, so a forgotten tab lets the Machine stop. */
export const IDLE_MS = 3 * 60_000;
