export type JoinMethod = "quick" | "private made" | "code" | "rejoin";
export type EndReason =
    | "left"
    | "idle"
    | "full"
    | "room full"
    | "room closed"
    | "over budget"
    | "no answer"
    | "lost"
    | "page closed";

type Context = Record<string, string | number>;
type Operation = { operationKey: string; context: Context };
export type Rum = {
    onReady(callback: () => void): void;
    addAction?(name: string, context: Context): void;
    startFeatureOperation?(name: string, options: Operation): void;
    succeedFeatureOperation?(name: string, options: Operation): void;
    failFeatureOperation?(name: string, failure: "error" | "abandoned", options: Operation): void;
};

type Join = { operationKey: string; how: JoinMethod; started: number };
const JOIN = "join_room";

export function roomRum(
    sdk: () => Rum | undefined,
    holdMs: number,
    /** How long the server keeps a seat nobody is in. */
    vacantMs: number,
    now = () => performance.now(),
) {
    let sequence = 0;
    let pending: Join | undefined;
    let stay:
        | {
              at: number;
              join: Join;
              /** Most people at once, or 0 before the first image. */
              peak: number;
              /** Fewest seats taken so far. */
              fewest: number;
              grabs: number;
              lastGrab: number;
              corrections: number;
              lastCorrection: number;
          }
        | undefined;
    function send(emit: (rum: Rum) => void) {
        try {
            sdk()?.onReady(() => {
                try {
                    // Until its script loads, the SDK is a stub that only queues. The loaded one replaces it.
                    const rum = sdk();
                    if (rum) emit(rum);
                } catch {
                    // Telemetry never drives the game.
                }
            });
        } catch {
            // The SDK is optional.
        }
    }
    function result(join: Join, at: number, extra: Context): Operation {
        const wait = at - join.started;
        return {
            operationKey: join.operationKey,
            context: {
                wait_ms: Math.round(wait),
                how: join.how,
                passed_hold: Number(wait > holdMs),
                ...extra,
            },
        };
    }
    function observe(people: number, grab?: number, correctedTick?: number) {
        if (!stay || !people) return;
        if (stay.peak === 0) {
            const outcome = result(stay.join, stay.at, { people });
            send((rum) => rum.succeedFeatureOperation?.(JOIN, outcome));
            stay.peak = 1;
            stay.fewest = people;
        }
        stay.fewest = Math.min(stay.fewest, people);
        // A seat taken on arrival may be one just left, even this visitor's own before a reload.
        const since = now() - stay.at;
        const arrived = people > stay.fewest;
        if (people > 1 && (stay.peak > 1 || arrived || since >= vacantMs)) {
            if (stay.peak < 2) {
                const since_join_ms = arrived ? Math.round(since) : 0;
                send((rum) => rum.addAction?.("room_met", { since_join_ms }));
            }
            stay.peak = Math.max(stay.peak, people);
        }
        if (grab !== undefined && grab > stay.lastGrab) {
            stay.lastGrab = grab;
            stay.grabs++;
        }
        if (correctedTick !== undefined && correctedTick > stay.lastCorrection) {
            stay.lastCorrection = correctedTick;
            stay.corrections++;
        }
    }
    return {
        start(how: JoinMethod, started: number) {
            // Distinguish attempts in the same RUM session, including across tabs. No room ID.
            const operationKey = `${performance.timeOrigin}:${++sequence}`;
            pending = { operationKey, how, started };
            send((rum) => rum.startFeatureOperation?.(JOIN, { operationKey, context: { how } }));
        },
        joined(at = now()) {
            if (!pending) return;
            // The seat is accepted, but only the first image tells us who else is there.
            stay = {
                at,
                join: pending,
                peak: 0,
                fewest: 0,
                grabs: 0,
                lastGrab: 0,
                corrections: 0,
                lastCorrection: -1,
            };
            pending = undefined;
        },
        failed(why: EndReason, wentSolo: boolean) {
            if (!pending) return;
            const outcome = result(pending, now(), { why, went_solo: Number(wentSolo) });
            pending = undefined;
            const failure = why === "page closed" ? "abandoned" : "error";
            send((rum) => rum.failFeatureOperation?.(JOIN, failure, outcome));
        },
        observe,
        ended(why: EndReason, wentSolo: boolean, samples: readonly number[] = []) {
            if (!stay) return;
            // An accepted seat can go away before the first image arrives.
            if (stay.peak === 0) observe(1);
            const { at, peak: peak_people, grabs, corrections: prediction_corrections } = stay;
            const seconds = (now() - at) / 1000;
            stay = undefined;
            const sorted = samples.filter(Number.isFinite).sort((a, b) => a - b);
            const mid = Math.floor(sorted.length / 2);
            send((rum) =>
                rum.addAction?.("room_ended", {
                    why,
                    went_solo: Number(wentSolo),
                    seconds,
                    peak_people,
                    grabs,
                    prediction_corrections,
                    ...(sorted.length && {
                        median_rtt_ms: (sorted[mid]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2,
                        worst_rtt_ms: sorted.at(-1)!,
                    }),
                }),
            );
        },
    };
}
