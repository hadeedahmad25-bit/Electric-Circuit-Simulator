# Prompts used

This file records the main prompts used during development and the results observed. The results distinguish implemented features from tests that have actually been run.

## Prompt 1 — given to ChatGPT

> This is my first semester project, I'm a complete beginner in programming and don't have much idea about it, look at the pdf file and tell me how I'm supposed to work on this project. keep things simple and don't add unnecessary details

**Result:** ChatGPT explained the assignment and suggested a beginner-friendly development roadmap.

## Prompt 2 — given to the coding assistant

> I want to start building a DC circuit simulator using HTML, CSS and JavaScript. Create a simple initial version with one 12V battery and two 1kΩ resistors connected in series. Show a grid where I can place a DC voltage source, resistors, a ground and wires; these should be placeable and removable. Include a Run button that calculates the total resistance, current and voltage across each resistor. Use nodal analysis and also provide node voltages and branch currents. Keep the design clean and simple, store the code in separate HTML, CSS and JavaScript files, and explain the basic code structure before writing the code.

**Result:** An initial browser-based version was created with separate HTML, CSS and JavaScript files and the reference series circuit. Component values could be changed and components could be placed or removed.

## Prompt 3 — given to the coding assistant

> Improve the existing DC circuit simulator. Add voltage sources, current sources, resistors, wires and ground. Allow components to be added, deleted, rotated and edited directly. Make names and values editable, and allow voltage-source polarity and current-source direction to be reversed. Use an expandable grid and a three-panel layout with components, workspace, results and options. Add light and dark themes. Use nodal analysis to calculate node voltages and branch currents, and calculate component resistance, voltage, current and power where applicable. Add working voltmeters and ammeters, ten built-in test circuits, current-flow animation, and save/load circuit files. Keep the interface clean and beginner-friendly, handle invalid circuits clearly, review the existing code before changes, and avoid unnecessary complexity.

**Result:** The simulator was expanded with a circuit editor, source and resistor components, meters, a test-circuit menu, animation and circuit save/load. The solver and error handling were developed further in later iterations.

## Prompt 4 — given to the coding assistant

> Improve the existing DC circuit simulator by adding Light, Midnight, Graphite, Lavender, Retro and Warm Sand themes. Improve the current animation with smoother moving particles and directional arrows, and keep only Run and Stop controls. Add an option to show current division at junctions with branch currents and percentages. Also add V-I graphs, power analysis, KCL and KVL verification, a step-by-step explanation of nodal analysis, and export options for circuit diagrams and calculation results as PDF or image. Keep the interface clean and professional, preserve existing working features, review the code first and test the changes.

**Result:** The project gained additional themes, improved animation, analysis panels, graphs, KCL/KVL checks, solver explanations and PNG/PDF export. Current division was later removed in the final revision.

## Prompt 5 — final revision prompt

> Review my entire existing DC Circuit Simulator project before making the final changes. Keep the working features and: (1) remove all AC functionality and do not add capacitors or inductors; add a working switch, lamp, diode and op-amp with documented DC models; (2) start with a completely empty workspace; (3) make Test 1 the assignment reference (12 V, two 1 kΩ resistors in series), Test 2 a parallel circuit, and make the remaining tests easy-to-medium hand-calculable DC circuits including the new components, each with correct expected results; (4) remove current division completely; (5) add selectable display units (Auto, V/mV/µV, A/mA/µA, Ω/kΩ/MΩ, W/mW/µW) without changing solver values; (6) keep only Graphite, Light and Midnight themes and polish the interface; (7) review and test the whole project, including all components, the ten test circuits, missing ground, floating nodes and shorted sources, with independent hand calculations.

**Result:** The reviewed version contains a blank startup workspace, ten built-in DC test circuits, switch/lamp/diode/op-amp models, selectable display units, three themes, completely removed AC componenets, analysis features and save/load/export functions.  

