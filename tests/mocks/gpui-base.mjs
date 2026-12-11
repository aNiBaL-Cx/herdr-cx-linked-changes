import { element } from "./gpui-kit.mjs";

export const v_flex = () => element();
export const h_flex = () => element();
export const Scrollbar = { new: () => element(), vertical: () => element(), horizontal: () => element() };
export const v_virtual_list = () => element();
export const Popup = { new: () => element() };
// Records each Markdown text by id, so tests can read what a TextView shows.
export const markdowns = new Map();
export const TextView = { markdown: (id, text) => { markdowns.set(id, text); return element(); } };

// A text input state: tests set its text with `set_value()` and fire events with `emit()`.
export const inputs = [];
export const InputState = {
  new(opts = {}) {
    let text = opts.value ?? "", released = false;
    const handlers = {};
    const live = () => { if (released) throw new Error("input used after release"); };
    const i = {
      opts, focused: false,
      value: () => (live(), text),
      set_value: (v) => { live(); text = v; },
      on: (ev, fn) => { handlers[ev] = fn; return true; },
      focus: () => { i.focused = true; },
      release: () => { released = true; return true; },
      get released() { return released; },
      emit: (ev, cx) => handlers[ev]?.({}, cx),
    };
    inputs.push(i);
    return i;
  },
};
export const Input = { new: () => element() };
// A multi-line text state: same test surface as InputState, recorded in `inputs` too.
export const TextareaState = { new: (opts) => Object.assign(InputState.new(opts), { set_auto_grow() {}, set_rows() {} }) };
export const Textarea = { new: () => element() };
