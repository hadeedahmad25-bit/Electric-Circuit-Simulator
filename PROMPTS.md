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

