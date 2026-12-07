## What's Changed

### New Features
- **Fiber laser**: a Plasma / Laser switch at the top of the window for a fiber laser cutting metal, 3 kW to 12 kW. Every page then shows the laser's materials, checks, settings, lamps and counters. This has only been tested in simulation so far.
- **Laser material library**: power, speed, assist gas and pressure, nozzle, focus, cut height, pierce height and delay, kerf and height control for each metal and thickness. Starting materials for 3, 6 and 12 kW sources (mild steel, stainless steel and aluminium) come from published Raycus and IPG cutting tables; tune every one on test cuts.
- **Prepare laser cut**: checks the controller, the height control inputs, the program, the material and the focus, then sends pierce height, pierce delay, cut height and height control to grblHAL's plasma plugin and lists the nozzle, focus and gas to set. The laser never fires; you start the job with ncSender's Start button.
- **Auto focus for Raytools and WSX heads**: off by default. Raytools heads get the focus as 0 to 10 V on a grblHAL analog output (M68), WSX heads through a homed extra axis (G53 G0). A focus outside the range you set is refused. This has only been tested in simulation so far.
- **Assist gas valves**: oxygen, nitrogen and air can each be switched by M8, M7, an aux output or by hand, and the program check warns when a cut runs without the material's gas.
- **Laser program check**: warns about S above the controller's highest value, rapid moves with the laser on while laser mode is off, a missing pierce dwell without height control, Z moves during height control, M3 when the material wants M4, the laser on with S0, and power or speed far from the material's.
- **Laser settings and diagnostics**: change laser mode, the highest S and the lowest S while the machine is idle, and watch Laser ON, Laser ready, Height UP and DOWN, the gas, the door and the emergency stop live.
- **Laser hours**: laser-on time since the laser source was replaced, with a limit you set, kept apart from the plasma electrode and nozzle.

### Improvements
- **New name**: Plasma Control is now Plasma & Laser Control. It updates in place and keeps your settings, materials and counters.

![The Plasma & Laser Control window in version 0.2.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.2.0/docs/window.gif)
