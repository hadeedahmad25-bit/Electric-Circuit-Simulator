# DC Circuit Simulator

A browser-based DC circuit simulator built with plain HTML, CSS and JavaScript. It lets you draw a DC circuit on a grid, solve it, and inspect node voltages, branch currents, component power and circuit checks.

## Run the simulator

1. Open the `code` folder.
2. Open `index.html` in a modern browser.
3. The workspace starts empty. Choose a circuit from **Test circuits** if you want an example.

No build step is required.

## Components and models

| Component | Model used |
|---|---|
| DC voltage source | Ideal voltage source; terminal `a` is positive. |
| DC current source | Ideal current source; arrow is from `a` to `b`. |
| Resistor | Ohm's law, `V = IR`; resistance must be greater than zero. |
| Lamp | Fixed resistance. Rated power controls the brightness indication and overload warning; filament heating is not simulated. |
| Switch | Ideal short when closed; open circuit when open. It can be toggled while working with the circuit. |
| Diode | Constant-voltage-drop model. When conducting, its voltage is `Vf`; when blocking, current is zero. Reverse breakdown and series resistance are not modelled. |
| Op-amp | Ideal DC model with zero input current and output limits. The output saturates at the selected limits. Output current is not limited, and supply pins are not represented. |
| Voltmeter / ammeter | Ideal meters: infinite input resistance / zero series resistance. |
| Wire / ground | Ideal connection; ground is the 0 V reference. All ground symbols represent the same node. |

**Important limitations:** This is a DC operating-point simulator, not a transient simulator. Lamp temperature, realistic diode curves, op-amp bandwidth, slew rate, supply current limits and non-ideal meter effects are not modelled. Positive-feedback op-amp circuits such as latches and Schmitt triggers are not supported.

## Solver overview

The solver uses **Modified Nodal Analysis (MNA)**. It first combines connected wire points into electrical nodes and selects ground as 0 V. It then builds a matrix equation `A x = z`.

The unknown vector contains:
- the voltage of each non-ground node; and
- the current through each voltage-defined branch, such as an ideal voltage source, closed switch, ammeter, conducting diode or op-amp output.

Resistors and lamps are represented by conductance (`1/R`) in the node equations. Current sources contribute known current values. The matrix is solved using LU decomposition with pivoting. Diode and op-amp states are updated and the system is solved again until their operating states are consistent or the solver reports that it cannot find a valid unique solution.

See `SOLVER_GUIDE.md` for a beginner-friendly explanation.

## Main features

- Add, move, rotate, flip, edit and delete components.
- Undo and redo circuit edits.
- Run and stop current-flow animation; toggle the switch while working.
- Display node voltages, branch currents, component voltage and power.
- Check Kirchhoff's Current Law (KCL), Kirchhoff's Voltage Law (KVL) and power balance.
- View V-I information and step-by-step solver equations.
- Select Auto or fixed display prefixes for voltage, current, resistance and power. This changes displayed numbers only; solver values remain in base SI units.
- Save and open circuit files (JSON).
- Export circuit diagrams and calculation reports as PNG or PDF.
- Graphite, Light and Midnight themes.
- Ten built-in circuits with expected results for practice and verification.

## Test circuits

1. Assignment reference: 12 V with two 1 kΩ resistors in series.
2. Two resistors in parallel.
3. Series-parallel resistor network.
4. Current source with parallel resistors.
5. Two voltage sources and three resistors.
6. Closed switch, lamp and resistor.
7. Open switch and two lamps.
8. One forward-biased and one reverse-biased diode.
9. Inverting op-amp amplifier.
10. Non-inverting op-amp with output saturation.

The expected values shown in the test menu are intended to be checked independently by hand. For the diode and op-amp tests, use the simplified models described above.

## Tests

### Solver tests

From the project root:

```bash
node tests/solver-tests.js
```

In the reviewed archive, this test completed with **410 checks passed and 0 failed**. It covers the built-in test circuits, component models, error handling, unit display, save/load, random resistor networks compared with a separate Gaussian-elimination calculation, and diode-state checks.

### Browser / UI tests

`tests/ui-tests.js` uses Playwright and Chromium. The script is included, but it could not be run in the review environment because the `playwright` package was not installed. To run it locally, install Playwright and its Chromium browser, then run:

```bash
npm install --save-dev playwright
npx playwright install chromium
node tests/ui-tests.js
```

Do not treat the UI tests as passed until this command completes successfully on your computer. The KCL/KVL assertion in `tests/ui-tests.js` has been tightened to require both checks to report a pass. The browser suite still needs to be run locally before its results can be claimed.

## Project files

- `code/index.html` — page structure.
- `code/style.css` — layout, symbols and themes.
- `code/app.js` — editor, circuit solver, analysis and interactions.
- `tests/solver-tests.js` — automated solver checks.
- `tests/ui-tests.js` — browser interaction tests (requires Playwright).
- `PROMPTS.md` — development prompt log and results.

