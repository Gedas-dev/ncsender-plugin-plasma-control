## What's Changed

### New Features
- **Plasma Control**: a new plugin for running a CNC plasma table from ncSender with grblHAL's plasma plugin and an external or built-in torch height control. This has only been tested in simulation so far.
- **Material library**: pierce height, pierce delay, cut height, cutting speed, kerf, cutting current and THC on or off for each material and thickness, with five mild steel starting points.
- **Prepare plasma cut**: checks the machine, firmware, program and material, then sends the material to the controller. You start the cut with ncSender's Start button; the plugin never starts a job or fires the torch.
- **Program check**: every program is checked as it loads for a missing torch-on, cutter compensation, Z moves during a cut, a cutting speed far from the material's and material lines grblHAL would ignore. Programs over 40,000 lines are loaded without the check.
- **Probe surface and dry run**: find the plate surface with the floating head or ohmic sensing, and watch the path with the torch commands taken out.
- **Controller and diagnostics**: see whether the plasma plugin is there, change its settings while the machine is idle, and watch arc voltage, arc ok, torch on, THC up and down, breakaway, emergency stop and anti-dive live.
- **Consumables**: pierces and arc-on time for the electrode and nozzle since each was replaced, with limits you set.

![The Plasma Control window in version 0.1.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.1.0/docs/window.gif)
