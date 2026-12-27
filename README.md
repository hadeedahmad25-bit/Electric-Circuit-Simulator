# DC Circuit Simulator

A browser-based **DC** circuit simulator in plain HTML, CSS and JavaScript. Build a circuit on a grid, press Run, and inspect node voltages, branch currents, power, Kirchhoff checks and V-I graphs. There is no build step and no AC, capacitor or inductor support.

## Run it

Open `code/index.html` in a modern browser. The workspace is **always empty at start-up**; the ten test circuits are loaded only from the **Test circuits** menu (top right).

## Components

| Component | Model used by the solver |
|---|---|
| DC voltage source | Ideal, `a` = + terminal |
| DC current source | Ideal, arrow from `a` to `b` |
| Resistor | Ohm's law (value must be > 0; use a wire for 0 Ω) |
| Switch | Ideal. Closed = 0 V short (like an ammeter), open = no connection. Double-click it or press `T` to toggle |
| Lamp | A fixed resistor. The rated power only sets the brightness (P / rating) and an overload warning; the resistance does not change with temperature |
| Diode | Constant-voltage-drop model: conducting = fixed drop Vf (default 0.7 V, current ≥ 0), blocking = no current while V ≤ Vf. No series resistance, no breakdown |
| Op-amp | Ideal: infinite gain, zero input current, V(+) = V(−) while linear. The output is clamped to the editable limits (default ±12 V) and then behaves as a fixed voltage. Output current is not limited and the supply pins are not drawn |
| Voltmeter / Ammeter | Ideal (infinite / zero resistance) |
| Wire, Ground | Ideal connection, 0 V reference (all grounds are the same node) |

Sign conventions: voltage = V(a) − V(b); current flows through a part from a to b; power = V·I (positive = absorbed, negative = supplied). Op-amp pins: `a` = +, `b` = −, `c` = output.

## Features

- Place, move, rotate, flip, delete, undo/redo, edit names and values in the Properties tab.
- Solver: Modified Nodal Analysis with LU decomposition. Diode and op-amp states are found by iterating until every device is consistent.
- Results, per-part table, KCL and KVL verification, power analysis, V-I graphs and a step-by-step nodal analysis.
- Current-flow animation (Run / Stop).
- Save / open circuit files (JSON; older files are still accepted).
- Export menu, exactly three options:
  1. **Circuit Diagram**: a PNG of the circuit diagram only.
  2. **Circuit + Results**: a PDF with the diagram and a results table (component, type, voltage, current, power) plus source voltage(s), total circuit current (only with a single source) and total power, on one portrait A4 page. Only solved values are written. It is refused with a message until a simulation has run successfully, and for very large circuits the table is shrunk and finally cut off with a "+ N more parts not shown" row.
  3. **Complete Analysis Report**: a multi-page A4 PDF with the diagram, the results and all available analysis (power analysis, KCL/KVL checks, V-I graphs, nodal analysis steps).
  The PDFs are images, so their text cannot be selected. Save / Open (circuit files) are separate and unchanged.
- **Live V/I labels**: Options → "Show voltage and current beside components" (off by default) writes `V = … · I = …` beside every part, below horizontal parts and left of vertical ones. The values come from the last successful simulation: they follow the display units, disappear when an edit invalidates the results, and update when a switch is toggled while the circuit is running (the circuit is solved again automatically).
- **Component search**: the box above the palette filters components by name as you type (Enter picks the first match, Esc clears it). Typing there never triggers tool shortcuts.
- **Display units**: Options → Display units. Auto, or a fixed prefix for voltage (V/mV/µV), current (A/mA/µA), resistance (Ω/kΩ/MΩ) and power (W/mW/µW). It affects only how numbers are shown (results, labels, graphs, exports); the solver always works in base units.
- Three themes: Graphite, Light, Midnight.

## Keyboard shortcuts

Shortcuts work anywhere on the page except while you are typing in a field (value boxes, dropdowns), so typing "4.7k" never starts a tool. The active tool is highlighted in the palette and shown in a pill at the top of the workspace ("Resistor R · click the grid to place · Esc to cancel").

| Key | Action |
|---|---|
| `R` `V` `I` `W` `G` | Resistor, DC voltage source, DC current source, Wire, Ground |
| `S` `L` `D` `O` | Switch, Lamp, Diode, Op-amp (the older `U` also works) |
| `A` `M` | Ammeter, Voltmeter |
| `1`–`9` | Select, V-source, I-source, Resistor, Wire, Ground, Voltmeter, Ammeter, Delete (unchanged) |
| `Esc` | Cancel the tool (and any half-placed part), back to Select; closes an open menu first |
| `Delete` / `Backspace` | Delete the selected part |
| `Ctrl+Z`, `Ctrl+Y` (or `Ctrl+Shift+Z`) | Undo, Redo |
| `Ctrl+S`, `Ctrl+O` | Save the circuit, open a circuit file |
| `Space` | Run / Stop the simulation. Holding Space and dragging still pans the grid (that does not toggle the simulation) |
| `+` / `-` | Zoom in / out |
| `Shift+R`, `F`, `T` | Rotate, flip polarity/direction, toggle the selected switch |

Changed from the previous version: `R` used to rotate the selected part; it now selects the resistor tool, and rotating is `Shift+R` (or the Rotate button in Properties). `Ctrl+Enter` still runs the simulation.

## Test circuits

1. Reference: 12 V with two 1 kΩ in series → 6 mA
2. Two resistors in parallel
3. Series-parallel
4. Current source into parallel resistors
5. Two voltage sources and three resistors
6. Closed switch and lamp
7. Open switch and two lamps
8. Forward and reversed diode
9. Inverting op-amp amplifier (−10 V)
10. Non-inverting op-amp that saturates at +12 V

Each one shows its hand-calculated expected result in the menu and in the Results tab.

## Error handling and limits

The simulator shows an error instead of a result for: no source, no ground, a shorted voltage source or a loop of ideal voltage sources/closed switches/ammeters, a node that has no path to ground but is driven by a current source or op-amp input, a conducting diode directly across a source, invalid property values, and an op-amp with positive feedback (latches/Schmitt triggers are not supported). A part cut off from ground that only touches resistors, lamps, an open switch or a blocking diode is solved with 0 current and a warning; its voltage is shown as undefined. The equivalent resistance is only shown for one source and no diode/op-amp. Maximum precision is double-precision floating point; results are rounded for display.

## Tests

```
node tests/solver-tests.js                                  # solver, analysis, units, save/load (no dependencies)
NODE_PATH=$(npm root -g) node tests/ui-tests.js             # browser tests; needs Playwright + Chromium
```

`solver-tests.js` checks all ten test circuits and every component against hand calculations, the error cases, an independent Gaussian-elimination solver on random resistor networks, and a brute-force check of diode states. `ui-tests.js` drives the real page: empty start-up, running every test circuit, placing parts by mouse, switch toggling, undo/redo, save/open, PNG/PDF exports, display units, themes, and every keyboard shortcut (including the Ctrl combinations, Space run/stop and pan, Esc, and typing in value fields).

## Files

- `code/index.html`, `code/style.css`, `code/app.js` — the application
- `tests/` — automated tests
- `PROMPTS.md` — prompts used during development
