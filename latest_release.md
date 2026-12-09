## What's Changed

### New Features
- **Plasma programs from DXF**: the Program page now makes plasma programs too, with kerf compensation, arc lead-ins, the cut order that keeps parts in place, copies and a preview. The plasma material is sent to grblHAL's plasma plugin at the top of the program. This has only been tested in simulation so far.
- **Plasma program settings**: a slow start and slower cutting of small holes for each plasma material. Both are off until you set them.

### Improvements
- **Own settings for each tool**: plasma and laser keep their own lead-ins and other Program page settings.
- **Small plasma holes**: holes smaller across than the sheet is thick are reported, since plasma does not cut them cleanly.

### Bug Fixes
- **Head lifted between cuts**: programs made with grblHAL's plasma plugin now lift the head after every cut before moving to the next one. Before, the laser head travelled at cut height and could catch a part that had tipped up.

![The Plasma & Laser Control window in version 0.4.0](https://raw.githubusercontent.com/Gedas-dev/ncsender-plugin-plasma-control/v0.4.0/docs/window.gif)
