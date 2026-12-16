## What's Changed

### Improvements
- **Lead-ins**: they keep clear of the other parts, their copies and the part itself. Where there is no room, the cut starts on another side or with a shorter lead-in, and the page tells you when it has to pierce on the line.
- **Copies**: on a new install, plasma copies start 10 mm apart instead of 5 mm. Saved settings stay as they are.
- **Program check**: it now reports rapid moves with the torch on, arcs the controller would refuse, and programs from older versions that hold a stray circle.
- **Drawing warnings**: the Program page tells you when parts touch, cross or lie closer together than the kerf.
- **Paper space**: a sheet border or title block on a layout is no longer cut.

### Bug Fixes
- **Dry run**: a torch or laser command written straight after a comment was left in, so the torch or laser could fire. It is now taken out. Programs that run macros or use named parameters get no dry-run copy, because they could still fire.
- **Laser probe**: with a probe offset larger than the lift, the head moved down after touching the sheet. It now always lifts. The lift is counted from the point where the head touched.
- **Rounded corners**: a program could hold a small full circle at a rounded corner, which cut into the part. Make your programs again with this version.
- **Probe errors**: when the probe move is refused, Z0 is no longer set and the head no longer moves.
- **Prepare**: it now always sends the values you see, also right after you change one, and no longer says Ready when the material was not sent.
- **Duplicate lines**: lines drawn twice are cut once, and parts that touch are no longer lost.
- **Small gaps**: closing a small gap beside an arc no longer makes an arc the controller refuses.
- **Blocks**: stretched, mirrored and repeated blocks are cut as drawn, and their layer 0 follows the layer they are placed on.
- **Inch drawings**: ellipses and splines are now as exact as in millimetre drawings.
- **Controller not read yet**: the Program page no longer says that the plasma plugin is missing.
- **Focus and gas pressure**: they can no longer share one analog output.

![The Plasma & Laser Control window in version 0.5.1](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.5.1/docs/window.gif)
