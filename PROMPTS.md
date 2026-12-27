# Prompts used

This file contains the prompts used during the development of the DC Circuit Simulator, along with a short description of the results.

## Prompt 1: (GIven to ChatGpt)
This is my first semester project, I'm a complete beginner in programming and don't have much idea about it, look at the pdf file and tell me how I'm supposed to work on this project. keep things simple and don't add unnecessary details
## Result:
ChatGpt provided a roadmap of the project and the details on how to work on it.

## Prompt 2: (Given to Claude)
I want to start building a DC circuit simulator using HTML, CSS and JavaScript. Create a simple initial version with one 12V battery and two 1kΩ resistors connected in series. show a grid where I can place a DC voltage source, resistors, a ground and wires, these should be placeable and removeable. Include a Run button that calculates the total resistance, current and voltage across each resistor, it should work on the basis of nodal analysis and it should also provide the node voltages and branch currents. Keep the design clean and simple, and store the code in separate HTML, CSS and JavaScript files. Explain the basic code structure before writing the code.
## Result:
Claude coded the working HTMl, JS and CSS files for the initial circuit (A voltage source of 12 V with two series resistances of 1k ohms, the values are changeable and the components can be removed and placed).
## Prompt 3: (Given to Claude)
Now you have to make changes to the existing codes according to this : I want to improve my existing DC circuit simulator and add the following features.
For the circuit editor, add voltage sources, current sources, resistors, wires and ground. Allow components to be added, deleted, rotated and edited by clicking directly on them. Their names and values should be changeable, along with the polarity of voltage sources and direction of current sources.
Make the workspace an infinite grid so I can build multiple circuits without running out of space. Use a three-panel layout with components on the left, the circuit workspace in the middle and results and other options on the right. Add light and dark themes.
For calculations, use nodal analysis to calculate the voltage at every node and current through every branch. Also calculate the resistance, voltage, current and power of components where applicable. Add working voltmeters and ammeters that can measure values at selected points in the circuit.
Add a section in the top-right corner containing 10 built-in test circuits that I can use to check the simulator against my own calculations.
Also add a current flow animation, and an option to save and load circuit files on my computer.
Keep the interface clean, professional and easy to use. Make sure all features work together and that the existing functionality is not broken. Pay special attention to the accuracy of the solver, including proper error handling for invalid circuits.
Before making changes, review the existing code and explain your plan. Keep the code organized and avoid unnecessary complexity.
## Result:
The simulator was expanded with additional components, circuit editing features, calculation results and ten built-in test circuits.
## Prompt 4: (Given to Claude):
Now make the following changes to the existing project : Improve the existing DC circuit simulator by adding more themes, including Light, Midnight, Graphite, Lavender, Retro and Warm Sand. Improve the current animation with smoother moving particles and directional arrows, and keep only Run and Stop controls. Add an option to show current division at junctions with branch currents and percentages.
Also add V-I graphs for components, a power analysis section, KCL and KVL verification, and a step-by-step explanation of the nodal analysis calculations. Add options to export the circuit diagram and calculation results as PDF or image.
Keep the interface clean and professional. Make sure all features work with the existing solver and don't remove or break anything that is already working. Review the existing code before making changes and test the new features properly.
## Result:
The interface was updated with six themes, improved current-flow animation, circuit analysis tools, V-I graphs and export options also added the complete node and mesh equations, verification of KCL and KVL and power analysis. These features still require further testing.

## Prompt 5: (Given to Claude)
Review my entire existing DC Circuit Simulator project before making the final changes. Keep the working features and: (1) remove any AC functionality, add a working switch, lamp, diode and op-amp with documented DC models; (2) start with a completely empty workspace; (3) make Test 1 the assignment reference (12 V, two 1 kΩ in series), Test 2 a parallel circuit, the rest easy-to-medium hand-calculable DC circuits including the new components, each with the correct expected result; (4) remove current division completely; (5) add selectable display units (Auto, V/mV/µV, A/mA/µA, Ω/kΩ/MΩ, W/mW/µW) without changing solver values; (6) keep only the Graphite, Light and Midnight themes and polish the interface; (7) review and test the whole project, including all components, the ten test circuits, missing ground, floating nodes and shorted sources, with independent hand calculations; (8) update README.md and PROMPTS.md. Do not claim a feature works unless it was tested.
## Result:
The app was reworked: new switch, lamp, diode and op-amp (with symbols, properties and solver models), empty start-up, ten new test circuits with expected results, current division removed, display-unit options, three themes, and an automated test suite (`tests/solver-tests.js`, `tests/ui-tests.js`). Testing found and fixed several real bugs: series diodes with a floating middle node were solved wrongly, tiny rounding dust (e.g. 1e-20 A) broke the power balance in idle circuits, double-clicking a switch did not toggle it in a real browser, and an open switch before a diode chain was reported as an error. All tests pass (see README for what they cover and the stated limitations).

## Prompt 6: (Given to Claude)
Add a "Quick Results Export" to the export menu: a single portrait A4 PDF with the circuit diagram and a clean results table (component name, type, voltage, current, power) plus source voltage, total circuit current and total power. Only real solved values, one page, refuse with a clear message if the circuit has not been solved successfully, keep the existing exports and do not touch the solver.
## Result:
A "Quick summary" entry in the Export menu creates `dc-circuit-quick-results.pdf` (one A4 page; table rows shrink for big circuits and are cut off with a "+ N more parts not shown" row). It is blocked with a message until a simulation has succeeded. Tested in the browser (valid one-page A4 PDF, refused for unsolved, edited-after-run and failed circuits). The PDF is an image, so its text cannot be selected.

## Prompt 7: (Given to Claude)
Add keyboard shortcuts and component selection: single keys R, V, I, W, G, S, L, D, O, A, M select placement tools with a clear indicator of the active tool; Delete, Ctrl+Z, Ctrl+Y, Ctrl+S, Ctrl+O, Space (start/stop), Escape (cancel tool) and +/- (zoom). Shortcuts must not fire while typing in fields, browser defaults must not interfere, existing features must keep working, and every shortcut must be tested. Do not modify the solver.Make only these three changes: (1) Live V/I Labels: an option to show or hide voltage and current values beside components, updating after successful simulations and switch changes; (2) Component Search: a search box above the component palette that finds components by name; (3) organise the exports into exactly three options: Circuit Diagram (PNG, diagram only), Circuit + Results (PDF, diagram and neat results table, preferably one A4 page) and Complete Analysis Report (PDF with diagram, results and all available analysis). Keep Save/Open unchanged, keep everything else, add nothing else, and update README.md and PROMPTS.md (append to the last prompt, no new prompt).
## Result:
All the requested shortcuts work and an active-tool pill is shown above the workspace (the palette also highlights the tool and shows the new letters). Two existing behaviours had to change because they clashed with the new keys: `R` now selects the resistor tool, so rotating the selected part moved to `Shift+R`; and `Space` now runs/stops the simulation on release, while Space + drag still pans. The old number keys, `U`, `F`, `T` and `Ctrl+Enter` still work. The solver was not changed. The browser test suite now checks each key, the Ctrl combinations, Esc cancelling a half-placed part, Space run/stop/pan, zoom, and that typing in value fields (including letters, Space and Backspace) behaves normally.The Options tab has "Show voltage and current beside components" (off by default); the palette has a search box (filters by name, hides empty group headings, Enter picks the first match, Esc clears it). The Export menu now has exactly three entries, Circuit Diagram (`dc-circuit-diagram.png`), Circuit + Results (`dc-circuit-results.pdf`, the earlier "Quick Results Export" renamed) and Complete Analysis Report (`dc-circuit-analysis-report.pdf`); the other PNG/PDF variants were removed. To keep labels current, toggling a switch while the circuit is running now solves it again. Save/Open, the solver and the calculations are unchanged. The browser tests were extended for the labels (values, switch changes, units, stale results), the search, and the three exports.




