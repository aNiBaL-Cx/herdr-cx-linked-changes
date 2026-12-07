// Element builders that accept any chain, recording each element's id, click handler and text.
export const UI = { clicks: new Map(), labels: new Map(), keys: new Map(), keydowns: [] };

export function element() {
  let id = null;
  const proxy = new Proxy(function () {}, {
    get(_t, name) {
      if (name === "then") return undefined;
      return (...args) => {
        if (name === "id") id = args[0];
        else if (name === "on_click" && id) UI.clicks.set(id, args[0]);
        else if (name === "on_key_down") { UI.keydowns.push(args[0]); if (id) UI.keys.set(id, args[0]); }
        else if (name === "child" && id && typeof args[0] === "string") UI.labels.set(id, args[0]);
        else if (name === "when" && args[0]) args[1](proxy);
        return proxy;
      };
    },
  });
  return proxy;
}

export const div = () => element();
export const svg = () => element();
export class View {}
