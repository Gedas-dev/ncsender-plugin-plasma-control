## What's Changed

### New Features
- **Laser**: a Plasma / Laser switch at the top of the window. Every page then shows the laser's materials, checks, settings, lamps and counters. This has only been tested in simulation so far.
- **Laser material library**: power, speed, passes, focus offset, air assist and M4 or M3 power for each material and thickness, with plywood, MDF, cardboard and engraving as starting points for a 10 W diode laser.
- **Prepare laser cut**: checks laser mode, the S range, the program, the material and the focus, then lists what to set. Nothing is sent and the laser never fires; you start the job with ncSender's Start button.
- **Laser program check**: warns about S above the controller's highest value, M3 when the material wants M4, the laser on with S0, Z moves while the laser is on, missing air assist, and power or speed far from the material's.
- **Probe surface and Go to focus for the laser**: find the material surface with a touch plate and move the head to the focus height plus the material's offset. A focus that would put the head into the work is refused.
- **Laser settings and diagnostics**: change laser mode, the highest S and the lowest S while the machine is idle, and watch Laser ON, Air assist, laser mode, the touch plate, the door and the emergency stop live.
- **Laser hours**: laser-on time since the laser source was replaced, with a limit you set, kept apart from the plasma electrode and nozzle.

### Improvements
- **New name**: Plasma Control is now Plasma & Laser Control. It updates in place and keeps your settings, materials and counters.

![The Plasma & Laser Control window in version 0.2.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.2.0/docs/window.gif)
