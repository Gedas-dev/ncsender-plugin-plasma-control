## What's Changed

### New Features
- **1 and 1.5 kW lasers**: starting materials for 1 and 1.5 kW sources, chosen on the Devices page.
- **Compressed air**: the 1 and 1.5 kW sets have air materials for 1 to 3 mm mild steel, stainless steel and aluminium.
- **Fume extraction**: programs made on the Program page can switch the extraction on before the first move and off at the end. Choose its output on the Devices page. It is off until you do.

### Improvements
- **Program check**: it now reports a laser pierce that has no beam power, and a program with no pierce when the controller has no plasma plugin.
- **Close button**: it is now at the top right of the window on every page, and all main buttons have one size.

### Bug Fixes
- **Laser pierce**: with laser mode on, the laser had no power during the pierce delay in programs made on the Program page. It now pierces at the power you set. Make your laser programs again with this version.
- **Laser-on delay**: with M4 the laser was off during this delay. It is now on.
- **Dry run**: laser and torch commands written as M3.0 or M 3 are now taken out too.

![The Plasma & Laser Control window in version 0.5.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.5.0/docs/window.gif)
