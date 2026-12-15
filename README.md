# DC Circuit Simulator

A browser-based DC circuit simulator built with HTML, CSS and
JavaScript. It lets you create circuits, run calculations and inspect
the results in one workspace.

## Features

-   Build circuits using DC voltage sources, current sources, resistors,
    wires and ground.
-   Add, remove, rotate and edit components, including source polarity
    and direction.
-   Solve circuits using Modified Nodal Analysis (MNA).
-   View node voltages, branch currents and component voltage, current
    and power.
-   Use built-in example circuits to test the simulator.
-   Run and stop the current-flow animation.
-   View circuit analysis, including KCL and KVL checks, power analysis,
    current division and node solver equations.
-   View V-I graphs for supported components.
-   Save and load circuit files.
-   Export circuit diagrams and calculation reports as images or PDFs.
-   Choose from six interface themes: Light, Midnight, Graphite,
    Lavender, Retro and Warm Sand.

## Run the project

1.  Download or clone this repository.
2.  Open the project folder.
3.  Open `index.html` in a modern web browser.

No build step or installation required.

## Project files

-   `index.html` --- page structure
-   `style.css` --- layout and visual styling
-   `app.js` --- circuit editor, solver and simulator features
-   `PROMPTS.md` --- prompts used during development and their results

## Notes

This project is intended for learning and experimenting with DC
circuits. Check important results with hand calculations before relying
on them. The simulator supports DC circuits; it is not an AC simulator.
