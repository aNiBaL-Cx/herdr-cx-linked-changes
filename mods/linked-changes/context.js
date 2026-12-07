// Which folder the panel follows, from Herdr's live data. Free of Herdr imports so it runs under
// Node for the tests: main.js passes spaces(), panes(), focused() and home() in.
//
// First hit wins, in the active space:
// 1. the focused terminal (a pane, or a layout block whose address may be `machine/tN`);
//    it is remembered per space in `last`;
// 2. the remembered terminal, re-read from panes(): focus is on a mod pane, or came back to one;
// 3. the first terminal in the focused tab, then in any tab of the space: nothing remembered yet,
//    or the remembered pane was closed;
// 4. the space's folder, else home.
// Returns { cwd, on }; `on` is the machine git runs on, null for this computer.
export function locate({ spaces, panes, focused, home }, last) {
  const space = spaces.find((s) => s.active);
  if (!space) return { cwd: null, on: null };
  const machine = space.machine ?? null;
  const tabs = new Set(space.tabs.map((t) => t.id));
  const terms = panes.filter((p) => p.terminal && p.cwd && tabs.has(p.tab));
  const f = focused?.space === space.id ? focused : null;
  if (f?.terminal) {
    const p = f.pane ? panes.find((x) => x.pane === f.pane) : null;
    const cwd = p?.cwd || f.cwd;
    if (cwd) {
      // A layout block lives in the layout, not the space: its address names its machine.
      const on = f.pane ? machine : f.terminal.includes("/") ? f.terminal.split("/")[0] : null;
      last.set(space.id, p ? { pane: p.pane } : { cwd, on });
      return { cwd, on };
    }
  }
  const l = last.get(space.id);
  if (l && !l.pane) return l;
  const p = (l && terms.find((x) => x.pane === l.pane)) || terms.find((x) => x.tab === f?.tab) || terms[0];
  return { cwd: p?.cwd || space.folder || (machine ? null : home), on: machine };
}
