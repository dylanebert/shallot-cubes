// Hold the budget's wall clock until the browser has a seat. Leave simulation and timers alone.
const now = Date.now();
let elapsed = 0;
Date.now = () => now + elapsed;
process.stdin.once("data", () => {
    elapsed = 50_000;
    process.stdin.pause();
});
