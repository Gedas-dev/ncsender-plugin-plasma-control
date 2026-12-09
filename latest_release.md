## What's Changed

### New Features
- **Program page**: make a fiber laser program from a DXF drawing. Parts and holes are found by themselves, with kerf compensation, lead-ins and lead-outs, overcut, micro-joints, cooling points, copies in a grid and a preview, then load it into ncSender or download it. Loading never fires the laser or moves the machine. This has only been tested in simulation so far.
- **Layer settings as in Raytools 2DCutAhead**: pierce power, up to three pierce steps with their own height, time, power, gas pressure and focus, laser-on delay, extra blow, slow start and slow stop for each laser material. All are off until you set them.
- **Gas pressure valve**: a proportional valve on a 0 to 10 V output sets the pierce and cut pressure in made programs.
- **Cut order that keeps parts in place**: holes before their part, and a part inside a hole before that hole.

### Improvements
- **Laser first**: a new install opens on the laser, and Laser comes first in the switch. Plasma settings you already have stay on plasma.
- **Laser program check**: M3 used only to pierce, then M4 to cut, is no longer reported, and beam-off gaps (S0) after the cut has started count as micro-joints, not as a mistake.

### Bug Fixes
- **Material note**: the laser material card named the old 1.5 kW cutting data; it now names the 3, 6 and 12 kW tables in use.
- **New materials**: a material added from another one no longer shares its settings with it.

![The Plasma & Laser Control window in version 0.3.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.3.0/docs/window.gif)
