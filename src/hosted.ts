import type { Game } from "@dylanebert/shallot/multiplayer";
import { GAME } from "./network";

/** The game as the hosted server and its pages agree on it: a dropped seat is held for 10 seconds. */
export const RECONNECT_MS = 10_000;
export const HOSTED: Game = { ...GAME, reconnectMs: RECONNECT_MS };
/** Rooms one performance-1x core is budgeted for. */
export const MAX_ROOMS = 5;
