# Arrival-based protocol steps

Status: tested in simulation only (`tests/test_ewod_runner.py`, fake DropBot).
Not yet tested on hardware.

## What changed

| File | Change |
| --- | --- |
| `ewod_runner.py` (new) | Step route with accurate timing and arrival detection, Stop, calibration, run log, watchdog, one lock for all DropBot calls |
| `app.py` | Registers the new routes; existing routes take the lock; the realtime test can be stopped; "passive" capacitance no longer returns 0 for disabled channels |
| `static/js/chip.js` | Play sends each step to Flask and waits for the result; Stop switches the hardware off; calibration buttons |
| `templates/index.html` | Three new step settings and two calibration buttons |

## Behaviour change to know about

**Play now drives the hardware when Realtime Mode is ON.** With Realtime
Mode OFF, Play only highlights the steps, as before.

## How a step ends

| "Step ends" setting | Meaning of Duration | Ends when |
| --- | --- | --- |
| After the full duration | Exact hold time | The time is up |
| On arrival (calibrated level) | Maximum time | Capacitance stays above the level for 3 readings, after Min time |
| On arrival (capacitance settles) | Maximum time | Capacitance has risen at least 10% and the last 6 readings stay within 3% |

With the calibrated level, a droplet that does not arrive stops the
protocol with a message. With the "settles" rule, the protocol continues
after the maximum time, because that rule cannot tell "never moved" from
"was already there".

## Calibrating the arrival level

1. Turn Realtime Mode ON.
2. Select the target electrode, with no droplet on it. Click **Calibrate empty**.
3. Put a droplet on it, select it again. Click **Calibrate covered**.
4. The status line shows the step in pF and how many times larger it is
   than the noise. Values are saved in `experiments/capacitance-calibration.json`.

Calibration is stored per set of electrodes. A step that switches on a set
with no calibration falls back to the "settles" rule and says so in the
browser console.

## Run log

Each Play with Realtime Mode ON writes `experiments/runs/<run id>/`:

- `meta.json`: start time, the protocol, the calibration in use
- `steps.csv`: one line per step (requested and actual duration, arrived or not, arrival time, first/last/max capacitance)
- `readings.csv`: every capacitance reading with its time
- `end.json`: finished, stopped or failed

The browser sends its own clock (`client_time_ms`) with each step, so video
frames can be lined up with the log.

## Safety

- Stop sets a flag first, then switches every electrode off. A running step
  notices within one reading (about 25 ms).
- Between steps the electrodes stay on, so the droplet is held. If no
  command follows for 5 s, a watchdog switches everything off.
- A second step, a manual command or a capacitance measurement is refused
  while a step is running. A manual "all off" acts as Stop.

## First hardware test

1. One droplet, one step, "After the full duration", 1 s. Check that the
   electrode switches on and that Stop works.
2. Calibrate one electrode. Check that the step is many times the noise.
3. One move with "On arrival (calibrated level)". Compare the reported
   arrival time with what you see.
4. Only then run a longer protocol.

## Known limits

- `measure_capacitance()` reads the total of the electrodes that are on.
  For a step with several electrodes on, the level applies to the total.
- The level rule needs a calibration for exactly that set of electrodes.
- Reading speed depends on DropBot and USB; the default asks for one
  reading every 25 ms.
