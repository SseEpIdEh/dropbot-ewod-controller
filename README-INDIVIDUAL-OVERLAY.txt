EWOD Individual Electrode Overlay v1.8 (Oct 21, 2026)

What is included
  static/js/calibration.js   builds on V1.7 8-point + global adjustment
  static/js/ui-controls.js   builds on Vision V4.2

No change to:
  chip.js, hardware commands, channel map, original SVG, app.py, style.css, index.html.

IMPORTANT BEFORE INSTALL
  If currently adjusting the global overlay, click Save Alignment on an empty
  chip FIRST so your work is not lost on restart. Saved localStorage calibration
  is preserved by this update; do not click Reset Saved.

Installation on Mac:
  cd ~/ewod-ui
  cp static/js/calibration.js static/js/calibration.js.before-v1.8
  cp static/js/ui-controls.js static/js/ui-controls.js.before-v1.8
  unzip -o ~/Downloads/ewod-individual-overlay-v1.8.zip -d ~/ewod-ui
  python app.py

In Chrome: Command+Shift+R after restarting Flask.

Workflow:
  1. Keep camera and physical chip fixed. Restore Saved Magenta if needed.
  2. If global calibration is unsaved, use Save Reference on EMPTY chip.
  3. Click Edit Individual Electrodes.
  4. Click a magenta electrode to select/drag it OR choose electrode by ID from
     dropdown (channel is shown for recognition only); nudge up/down/left/right
     2 pixels per click; widen/narrow/taller/shorter 1% per click.
  5. Reset Selected reverts just that electrode; Cancel Edits reverts all edits
     from current session without touching previously saved changes.
  6. Save Electrode Edits to store local corrections in this browser's localStorage.
  7. After saving and with an EMPTY chip, run Precision Align + Check.
  8. Refresh normally to verify automatic restoration. Restore Saved Magenta
     reloads both the SAVED global matrix and SAVED individual corrections.

Important limitations:
  - No physical camera/chip movement after saving. A matching digital zoom and
    pan alone cannot prove that the real camera/chip has not moved.
  - Restoring the same view also needs identical camera identity, resolution and
    unchanged SVG electrode paths. Physical relocation requires re-registration.
  - This is a non-destructive software overlay/mask correction, not an SVG or
    PCB geometry fix. It does not change DropBot channel assignment.
  - Detection uses the local polygon corrections, but requires precision
    verification again. The known mirrored SVG electrode should ultimately be
    corrected in the original electrode geometry before full experiments.
  - Browser site-data clearing, private browsing, or changing to a different
    hostname/port can lose or isolate the saved localStorage state.
  - Changes to geometry after v1.8 can invalidate the saved alignment safely.

Testing performed: JS syntax checks; simulated Chromium browser testing of
nudge and scale, drag, per-electrode isolation, save, rollback, restore, and
fresh-page recovery with the uploaded electrode SVG. Not yet validated on
live camera/DropBot hardware.
