import type { World } from "@dylanebert/shallot";
import { mountTouchButton, TouchControls } from "./player";

export function hud(container: HTMLElement, world: World) {
    const touch = world.resource(TouchControls);
    touch.grab = mountTouchButton(container, world, "Grab", "grab");
    touch.throw = mountTouchButton(container, world, "Throw", "throw");
    const reticle = document.createElement("span");
    reticle.className = "reticle";
    reticle.ariaHidden = "true";
    const dot = document.createElement("span");
    dot.className = "reticle-dot";
    reticle.append(dot);
    container.append(reticle);
    return () => reticle.remove();
}
