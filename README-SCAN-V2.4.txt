EWOD Vision V4.5 / UI Scan Update v2.4
====================================
Updates the existing ui-controls.js from EWOD Smart Detection V2.3.

NEW:
- Show Magenta / Hide Magenta: changes only preview-canvas visibility, remembers preference after refresh. Does not change calibration or electrode masks.
- Scan All Electrodes (diagnostic, no actuation): when Preview Detection is running and a matching empty-chip reference is loaded, takes 16 processed camera frames and checks changed pixels INSIDE EVERY mapped electrode region intersecting the current ROI. Results are sorted by camera position, top-to-bottom and left-to-right. A collapsed detail view lists each scanned electrode/channel.
- Explicit ANALYZING progress during each real scan, followed by SCAN COMPLETE.

IMPORTANT:
- Changed pixels are only candidates. Persistent reflections, bubbles, moving glass, and electrode edges can look like droplets. The scan does NOT certify a droplet count or validate individual droplets.
- All calibration, previous ROI and saved-reference code is unchanged.
- DropBot hardware calls are unchanged; both Scan All Electrodes and Preview Detection are read-only.
- Only mapped electrode regions intersecting ROI can be scored. Total counts show how many were analyzed relative to known SVG shapes.
- Zoom, ROI, chip position, glass, camera or lighting changes may invalidate the captured empty-chip reference.

INSTALL (after backup, from ~/ewod-ui):
  cp static/js/ui-controls.js static/js/ui-controls.js.before-v2.4
  unzip -o ~/Downloads/ewod-scan-all-v2.4.zip -d ~/ewod-ui
  python app.py
Then hard-refresh Chrome (Cmd+Shift+R).

WORKFLOW:
1. Restore camera view, saved calibration and empty-chip reference as needed.
2. Start Preview Detection (No Actuation).
3. Click Scan All Electrodes and watch ANALYZING for 16 processed frames.
4. Expand All electrode readings to inspect changes by channel in camera order.
5. Use Hide Magenta as desired without losing the saved mapping.

Tests: node --check and a synthetic 16-frame scan/order test passed.
Not validated with the live DropBot/camera.
