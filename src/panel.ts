/** What the room panel shows. */
export interface View {
    title: string;
    /** The hosted room's code. Without one there is no link to copy and nothing to leave. */
    code?: string;
    /** Nothing can be pressed while a room is being entered or left. */
    busy?: boolean;
    notice?: string;
    /** Names the one press the notice offers. */
    retry?: string;
}

function element<T extends HTMLElement = HTMLElement>(id: string) {
    return document.getElementById(id) as T;
}

export function mountPanel(press: {
    retry(): void;
    leave(): void;
    create(): void;
    join(code: string): void;
    link(): string;
}) {
    const chrome = document.querySelector<HTMLElement>(".ec.controls")!;
    const panel = element<HTMLDetailsElement>("panel");
    const code = element<HTMLInputElement>("code");
    const copy = element<HTMLButtonElement>("copy");
    const retry = element<HTMLButtonElement>("retry");
    // Only the code field takes focus; the keys stay with the game otherwise.
    chrome.addEventListener("mousedown", (event) => {
        if (event.target === code) return;
        event.preventDefault();
        code.blur();
    });
    retry.onclick = press.retry;
    element("leave").onclick = press.leave;
    element("create").onclick = press.create;
    element<HTMLFormElement>("join").onsubmit = (event) => {
        event.preventDefault();
        code.blur();
        press.join(code.value.trim().toUpperCase());
    };
    let copied: ReturnType<typeof setTimeout> | undefined;
    copy.onclick = async () => {
        clearTimeout(copied);
        copy.textContent = await navigator.clipboard.writeText(press.link()).then(
            () => "Link copied",
            () => "Copy failed",
        );
        copied = setTimeout(() => {
            copy.textContent = "Copy link";
        }, 1500);
    };
    // On a phone an open panel gives the screen back to the first touch of the game.
    document.querySelector("canvas")!.addEventListener("pointerdown", (event) => {
        if (event.pointerType === "touch") panel.open = false;
        code.blur();
    });
    return {
        show(view: View) {
            chrome.hidden = false;
            element("place").textContent = view.title;
            element("here").hidden = !view.code;
            element("room-code").textContent = view.code ?? "";
            element("notice").hidden = !view.notice;
            element("reason").textContent = view.notice ?? "";
            retry.hidden = !view.retry;
            retry.textContent = view.retry ?? "";
            for (const control of chrome.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
                "button, input",
            ))
                control.disabled = !!view.busy;
        },
        close() {
            panel.open = false;
        },
        /** Offers a left room's code back in the field. */
        offer(room: string) {
            code.value = room;
        },
    };
}
