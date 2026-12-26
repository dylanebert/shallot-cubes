import { runApp, shallotDark } from "@dylanebert/shallot";
import { AppPlugin } from "./app";
import { hud } from "./hud";
import { hosted, Network, solo } from "./runtime";

const page = new URL(location.href);
const address = page.searchParams.get("server") ?? import.meta.env?.VITE_SHALLOT_SERVER;
const server = typeof address === "string" && address ? new URL(address, page) : undefined;
const loading = shallotDark({
    bootstrap: document.querySelector<HTMLElement>("[data-shallot-bootstrap]") ?? undefined,
});
const topology = server
    ? hosted(
          server,
          { code: page.searchParams.get("room") ?? undefined },
          { close: (error) => loading.error?.(error) },
      )
    : await solo();
await runApp({
    plugins: [topology.plugin, AppPlugin],
    setup(world) {
        world.resource(Network).topology = topology;
    },
    ui: hud,
    loading,
});
