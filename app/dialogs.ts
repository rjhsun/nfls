import { escape } from "./draw.ts";

/** Shows a dialog. `html` goes inside a form. Resolves with the value of the button pressed, or "" for Esc. */
function open(html: string, setup?: (dialog: HTMLDialogElement, close: (value: string) => void) => void): Promise<string> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.innerHTML = `<form method="dialog">${html}</form>`;
    document.body.append(dialog);
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue);
    });
    setup?.(dialog, (value) => dialog.close(value));
    dialog.showModal();
  });
}

const buttons = (list: [value: string, text: string][]) =>
  // Enter presses the first button in the page, so the main one comes first and is moved with CSS order.
  `<menu>${list.map(([value, text], i) => `<button value="${value}" style="order:${list.length - i}"${i === 0 && value !== "" ? ' class="main"' : ""}>${escape(text)}</button>`).join("")}</menu>`;

export async function message(title: string, lines: string[]): Promise<void> {
  const body = lines.length > 1 ? `<ul>${lines.map((l) => `<li>${escape(l)}</li>`).join("")}</ul>` : `<p>${escape(lines[0] ?? "")}</p>`;
  await open(`<h2>${escape(title)}</h2>${body}${buttons([["ok", "Close"]])}`);
}

export const ask = (title: string, text: string, choices: [value: string, text: string][]): Promise<string> =>
  open(`<h2>${escape(title)}</h2><p>${escape(text)}</p>${buttons(choices)}`);

/** Asks for one line of text. `check` returns what is wrong with it, or nothing. */
export async function askText(title: string, label: string, value: string, check: (text: string) => string | undefined): Promise<string | undefined> {
  let result: string | undefined;
  await open(
    `<h2>${escape(title)}</h2><label><span>${escape(label)}</span><input name="text" autocomplete="off" value="${escape(value)}"></label><p class="error"></p>${buttons([["ok", "OK"], ["", "Cancel"]])}`,
    (dialog) => {
      const input = dialog.querySelector("input")!;
      dialog.querySelector("form")!.addEventListener("submit", (e) => {
        if ((e.submitter as HTMLButtonElement | null)?.value !== "ok") return;
        const problem = check(input.value.trim());
        dialog.querySelector(".error")!.textContent = problem ?? "";
        if (problem) e.preventDefault();
        else result = input.value.trim();
      });
      queueMicrotask(() => input.select());
    },
  );
  return result;
}

export interface SaveChoice {
  name: string;
  library: string;
}

/** Asks for a name and a library. `addLibrary` opens a folder and returns its name. */
export async function askSave(
  start: SaveChoice,
  libraries: () => string[],
  addLibrary: () => Promise<string | undefined>,
  check: (choice: SaveChoice) => string | undefined,
): Promise<SaveChoice | undefined> {
  let result: SaveChoice | undefined;
  await open(
    `<h2>Save component</h2><label><span>Name</span><input autocomplete="off" value="${escape(start.name)}"></label>
     <label><span>Library</span><select></select></label><button type="button" class="link">Open a library folder...</button>
     <p class="error"></p>${buttons([["ok", "Save"], ["", "Cancel"]])}`,
    (dialog) => {
      const [input, select, error] = [dialog.querySelector("input")!, dialog.querySelector("select")!, dialog.querySelector(".error")!];
      const list = (chosen: string) => {
        const names = libraries();
        select.innerHTML = names.length ? names.map((n) => `<option${n === chosen ? " selected" : ""}>${escape(n)}</option>`).join("") : "<option value=''>Choose a folder...</option>";
      };
      list(start.library);
      const add = async () => {
        const added = await addLibrary();
        if (added) list(added);
        return added !== undefined;
      };
      dialog.querySelector(".link")!.addEventListener("click", () => void add());
      dialog.addEventListener("input", () => (error.textContent = ""));
      dialog.querySelector("form")!.addEventListener("submit", (e) => {
        if ((e.submitter as HTMLButtonElement | null)?.value !== "ok") return;
        // A library is just a folder, so without one this asks for it and then goes on.
        if (!select.value) {
          e.preventDefault();
          const button = e.submitter;
          return void add().then((added) => added && (e.target as HTMLFormElement).requestSubmit(button));
        }
        const choice = { name: input.value.trim().replace(/\s+/g, "_"), library: select.value };
        const problem = check(choice);
        error.textContent = problem ?? "";
        if (problem) e.preventDefault();
        else result = choice;
      });
      queueMicrotask(() => input.select());
    },
  );
  return result;
}

/** Lets the user pick a component to open. */
export function askComponent(title: string, groups: { heading?: string; items: { ref: string; label: string }[] }[]): Promise<string> {
  const list = groups.map((g) => `${g.heading ? `<p class="none">${escape(g.heading)}</p>` : ""}${g.items.map((i) => `<button type="button" data-ref="${escape(i.ref)}">${escape(i.label)}</button>`).join("")}`).join("");
  return open(`<h2>${escape(title)}</h2><div class="list">${list}</div>${buttons([["", "Cancel"]])}`, (dialog, close) => {
    dialog.querySelector(".list")!.addEventListener("click", (e) => {
      const ref = (e.target as HTMLElement).dataset.ref;
      if (ref) close(ref);
    });
  });
}

export const showKeys = (): Promise<string> =>
  open(`<h2>Keys and mouse</h2><table>${[
    ["Click or drag a part", "Place it on the sheet"],
    ["Drag from a pin", "Draw a wire"],
    ["Drag the loose end of a wire", "Connect it to a pin or a wire"],
    ["W", "Start the wire tool. Click to begin and to add corners"],
    ["L", "Name a wire. Wires with the same name are connected"],
    ["R, M", "Rotate or mirror the selection"],
    ["Drag, Shift+click", "Move the selection, add to it"],
    ["Drag on empty space", "Select everything inside the box"],
    ["Arrow keys", "Move the selection, or the view if nothing is selected"],
    ["Del", "Delete the selection"],
    ["Ctrl+C, Ctrl+X, Ctrl+V", "Copy, cut, paste"],
    ["Ctrl+Z, Ctrl+Y", "Undo, redo"],
    ["Ctrl+S, Ctrl+O", "Save, open a schematic"],
    ["Double-click a part", "Look inside, even during a run"],
    ["Schematic, Symbol", "Switch between the circuit and its symbol"],
    ["F5", "Run or stop. Stop before changing the circuit"],
    ["Click an input", "Switch between 0 and 1 during a run"],
    ["Mouse wheel", "Zoom. Hold Shift to move sideways"],
    ["Drag with the right button", "Move around the sheet"],
    ["Mouse wheel on the waveforms", "Zoom"],
    ["Drag the waveforms", "Go back in time"],
    ["Point at the waveforms", "Show the values at that moment"],
    ["F", "Fit everything in the window"],
    ["Esc", "Cancel"],
  ].map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("")}</table>${buttons([["ok", "Close"]])}`);
