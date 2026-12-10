"""Arrival-based protocol steps, capacitance calibration, Stop and run logging.

This module adds hardware routes that app.py registers as a Flask blueprint.

Why it exists
-------------
* A protocol step used to be "electrodes on for N seconds", timed in the
  browser.  Here the step is timed on the computer that talks to DropBot,
  with a monotonic clock, and it can end early when the droplet has arrived.
* Arrival is read with the firmware's ``capacitance()`` routine, which
  measures the electrodes that are ON right now without switching anything.  (The older
  "Measure Passive" button uses ``channel_capacitances()``, which switches
  every other electrode off and drives the measured one alone for a moment.)
* Every DropBot call goes through one lock, so two requests cannot talk to
  the serial port at the same time.
* Each run writes one folder with the settings, every capacitance reading
  and one summary line per step.

Nothing here was tested on real hardware by its author.  Test with one
droplet and one step first.
"""

import csv
import json
import threading
import time
import uuid
from datetime import datetime, timezone
from functools import wraps
from pathlib import Path

import numpy as np
from flask import Blueprint, jsonify, request

# ---------------------------------------------------------------------------
# Shared state
# ---------------------------------------------------------------------------

# One lock for every DropBot serial call, in every route.
dropbot_lock = threading.RLock()

# Set by Stop.  Every wait in this module wakes up when it is set.
stop_event = threading.Event()

# Held while a protocol step is running.
step_busy = threading.Lock()

# Runs that were stopped; a late step request for one of them is refused.
_stopped_runs = set()

# Protects the log files and the calibration file.
_file_lock = threading.Lock()

BASE_DIR = Path(__file__).resolve().parent
RUNS_DIR = BASE_DIR / "experiments" / "runs"
CAL_FILE = BASE_DIR / "experiments" / "capacitance-calibration.json"

# If the browser disappears after a step, electrodes are switched off after
# this many seconds without a new command.
WATCHDOG_S = 5.0

# Limits on what a single step may ask for.
MAX_STEP_S = 120.0
MIN_PERIOD_S = 0.010

# "level" rule: this many readings in a row must be above the level.
LEVEL_CONSECUTIVE = 3

# "plateau" rule: the last PLATEAU_WINDOW readings must stay within
# PLATEAU_BAND of their mean, after a rise of at least `rise_fraction`.
PLATEAU_WINDOW = 6
PLATEAU_BAND = 0.03

_watchdog_timer = None
_watchdog_lock = threading.Lock()


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def _channel_key(channels):
    return ",".join(str(c) for c in sorted(set(int(c) for c in channels)))


def _error(message, status=400, **extra):
    payload = {"ok": False, "error": message}
    payload.update(extra)
    return jsonify(payload), status


def parse_channels(raw, number_of_channels):
    """Return a sorted list of valid channel numbers, or raise ValueError."""
    try:
        channels = sorted({int(c) for c in raw})
    except (TypeError, ValueError):
        raise ValueError("Invalid channel list.")
    if not channels:
        raise ValueError("No channels selected.")
    bad = [c for c in channels if c < 0 or c >= number_of_channels]
    if bad:
        raise ValueError("Invalid DropBot channels: " + str(bad))
    return channels


def apply_channels(proxy, channels, voltage, frequency):
    """Switch exactly `channels` on, everything else off."""
    with dropbot_lock:
        n = int(proxy.number_of_channels)
        mask = np.ones(n, dtype=np.uint8)      # 1 = disabled
        for c in channels:
            mask[c] = 0                        # 0 = enabled
        proxy.set_disabled_channels_mask(mask)
        proxy.frequency = frequency
        proxy.voltage = voltage
        states = [0] * n
        for c in channels:
            states[c] = 1
        proxy.set_state_of_channels(states, append=False, verify=True)


def all_off(proxy):
    if proxy is None:
        return
    with dropbot_lock:
        proxy.turn_off_all_channels()


# Samples per capacitance reading.
CAP_SAMPLES = 50

# Which way of reading capacitance works on this DropBot and this Python
# environment.  Chosen on the first reading and then kept, so every reading
# in a session is taken the same way.
_cap_method = {"name": None, "proxy_id": None}


def _cap_firmware(proxy):
    """Firmware routine; the one channel_capacitances() uses internally."""
    return float(proxy.capacitance(CAP_SAMPLES))


def _cap_library_percentile(proxy):
    """Library routine, percentile method.

    The library's default method ("filtered_mean") fails with newer
    pandas/numpy ("invalid index to scalar variable"), so it is not used.
    """
    return float(proxy.measure_capacitance(
        n_samples=CAP_SAMPLES, amplitude="percentile_difference"))


def _cap_manual(proxy):
    """The library's filtered-mean formula, written with plain numpy."""
    volts = (np.asarray(proxy.analog_reads_simple(11, CAP_SAMPLES),
                        dtype=float) * 3.3 / 2 ** 16)
    v_abs = np.abs(volts - volts.mean())
    kept = v_abs[v_abs < v_abs.mean() * 1.5]
    amplitude = float(kept.mean()) if kept.size else float(v_abs.mean())
    return amplitude / float(proxy.measure_voltage()) * float(proxy.config.C16)


_CAP_METHODS = [
    ("firmware", _cap_firmware),
    ("library_percentile", _cap_library_percentile),
    ("manual_filtered_mean", _cap_manual),
]


def capacitance_method():
    return _cap_method["name"]


def read_once(proxy):
    """One capacitance reading in farads, of the electrodes that are ON."""
    if _cap_method["proxy_id"] != id(proxy):
        _cap_method["name"] = None
        _cap_method["proxy_id"] = id(proxy)

    chosen = _cap_method["name"]
    if chosen is not None:
        return dict(_CAP_METHODS)[chosen](proxy)

    errors = []
    for name, method in _CAP_METHODS:
        try:
            value = method(proxy)
            if not np.isfinite(value):
                raise ValueError("reading is not a finite number")
        except Exception as error:
            errors.append("%s: %r" % (name, error))
            continue
        _cap_method["name"] = name
        print("Capacitance method in use:", name)
        return value

    raise RuntimeError(
        "No capacitance method worked. " + " | ".join(errors))


def read_pf(proxy, n=1):
    """Capacitance of the electrodes that are ON now, in pF.

    Returns (mean, standard deviation, list of readings).
    Nothing is switched.
    """
    values = []
    with dropbot_lock:
        for _ in range(max(1, int(n))):
            values.append(read_once(proxy) * 1e12)
    mean = float(np.mean(values))
    std = float(np.std(values, ddof=1)) if len(values) > 1 else 0.0
    return mean, std, values


# ---------------------------------------------------------------------------
# Watchdog: electrodes never stay on forever if the browser goes away
# ---------------------------------------------------------------------------

def cancel_watchdog():
    global _watchdog_timer
    with _watchdog_lock:
        if _watchdog_timer is not None:
            _watchdog_timer.cancel()
            _watchdog_timer = None


def _arm_watchdog(get_proxy):
    global _watchdog_timer

    def _fire():
        if step_busy.locked():
            return
        try:
            all_off(get_proxy())
            print("WATCHDOG: no command for %.1f s -> ALL CHANNELS OFF"
                  % WATCHDOG_S)
        except Exception as error:      # pragma: no cover - hardware only
            print("Watchdog shutdown error:", repr(error))

    with _watchdog_lock:
        if _watchdog_timer is not None:
            _watchdog_timer.cancel()
        _watchdog_timer = threading.Timer(WATCHDOG_S, _fire)
        _watchdog_timer.daemon = True
        _watchdog_timer.start()


# ---------------------------------------------------------------------------
# Calibration store: empty and covered reading for a set of electrodes
# ---------------------------------------------------------------------------

def load_calibration():
    with _file_lock:
        if CAL_FILE.exists():
            try:
                return json.loads(CAL_FILE.read_text(encoding="utf-8"))
            except (ValueError, OSError):
                return {}
        return {}


def save_calibration(data):
    with _file_lock:
        CAL_FILE.parent.mkdir(parents=True, exist_ok=True)
        CAL_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")


def arrival_level_pf(channels, fraction):
    """Level in pF that counts as "arrived", or None without calibration."""
    entry = load_calibration().get(_channel_key(channels))
    if not entry or "empty" not in entry or "covered" not in entry:
        return None
    empty = entry["empty"]["mean_pf"]
    covered = entry["covered"]["mean_pf"]
    if covered <= empty:
        return None
    return empty + fraction * (covered - empty)


# ---------------------------------------------------------------------------
# Run log: one folder per run
# ---------------------------------------------------------------------------

STEP_FIELDS = [
    "run_id", "step_index", "label", "channels", "voltage", "frequency",
    "done_rule_requested", "done_rule_used", "duration_requested_s",
    "min_time_s", "level_pf", "t_start_iso", "t_start_run_s",
    "actual_duration_s", "arrived", "arrival_time_s", "end_reason",
    "n_readings", "c_first_pf", "c_last_pf", "c_max_pf", "client_time_ms",
]
READING_FIELDS = ["run_id", "step_index", "t_run_s", "t_step_s",
                  "capacitance_pf"]

_runs = {}      # run_id -> {"dir": Path, "t0": monotonic}


def _run_dir(run_id):
    info = _runs.get(run_id)
    return info["dir"] if info else None


def _append_csv(path, fields, rows):
    with _file_lock:
        new = not path.exists()
        with path.open("a", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields)
            if new:
                writer.writeheader()
            for row in rows:
                writer.writerow(row)


# ---------------------------------------------------------------------------
# Arrival rules
# ---------------------------------------------------------------------------

def _level_reached(readings, level_pf, min_time):
    if len(readings) < LEVEL_CONSECUTIVE:
        return False
    tail = readings[-LEVEL_CONSECUTIVE:]
    if tail[-1][0] < min_time:
        return False
    return all(c >= level_pf for _, c in tail)


def _plateau_reached(readings, min_time, rise_fraction):
    if len(readings) < PLATEAU_WINDOW:
        return False
    if readings[-1][0] < min_time:
        return False
    tail = [c for _, c in readings[-PLATEAU_WINDOW:]]
    mean = float(np.mean(tail))
    if mean <= 0:
        return False
    flat = (max(tail) - min(tail)) / mean < PLATEAU_BAND
    first = readings[0][1]
    risen = mean >= first * (1.0 + rise_fraction)
    return flat and risen


# ---------------------------------------------------------------------------
# Route helpers used by app.py
# ---------------------------------------------------------------------------

def hardware_route(off_is_stop=False, preempt=False):
    """Wrap an existing hardware route.

    * Takes the DropBot lock for the whole request.
    * Refuses the request while a protocol step is running, except:
      - off_is_stop: a request that switches everything off acts as Stop;
      - preempt: the request stops the step first (used by disconnect).
    """
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            cancel_watchdog()
            if step_busy.locked():
                is_off = False
                if off_is_stop:
                    data = request.get_json(silent=True) or {}
                    is_off = (not data.get("realtime_mode", False)
                              or not data.get("channels"))
                if preempt or is_off:
                    stop_event.set()
                    # Wait for the running step to notice and finish.
                    if step_busy.acquire(timeout=3.0):
                        step_busy.release()
                else:
                    return _error(
                        "A protocol step is running. Press Stop first.", 409)
            with dropbot_lock:
                return fn(*args, **kwargs)
        return wrapper
    return decorator


# ---------------------------------------------------------------------------
# Blueprint
# ---------------------------------------------------------------------------

def create_runner(get_proxy):
    """Build the blueprint.  `get_proxy()` returns the DropBot proxy or None."""
    bp = Blueprint("ewod_runner", __name__)

    # -- Stop -------------------------------------------------------------
    @bp.post("/api/dropbot/stop")
    def dropbot_stop():
        data = request.get_json(silent=True) or {}
        run_id = data.get("run_id")
        if run_id:
            _stopped_runs.add(str(run_id))
        stop_event.set()
        cancel_watchdog()
        proxy = get_proxy()
        try:
            all_off(proxy)
        except Exception as error:
            print("Stop shutdown error:", repr(error))
            return _error(str(error), 500)
        print("STOP -> ALL CHANNELS OFF")
        return jsonify({"ok": True, "hardware_channels_off":
                        proxy is not None})

    # -- Run start / end ----------------------------------------------------
    @bp.post("/api/run/start")
    def run_start():
        data = request.get_json(silent=True) or {}
        run_id = (datetime.now().strftime("%Y%m%dT%H%M%S") + "_" +
                  uuid.uuid4().hex[:6])
        folder = RUNS_DIR / run_id
        folder.mkdir(parents=True, exist_ok=True)
        _runs[run_id] = {"dir": folder, "t0": time.monotonic()}
        meta = {
            "run_id": run_id,
            "started_iso": _now_iso(),
            "started_unix_s": time.time(),
            "client_time_ms": data.get("client_time_ms"),
            "meta": data.get("meta", {}),
            "protocol": data.get("protocol", []),
            "calibration": load_calibration(),
        }
        with _file_lock:
            (folder / "meta.json").write_text(
                json.dumps(meta, indent=2), encoding="utf-8")
        stop_event.clear()
        return jsonify({"ok": True, "run_id": run_id,
                        "folder": str(folder)})

    @bp.post("/api/run/end")
    def run_end():
        data = request.get_json(silent=True) or {}
        run_id = str(data.get("run_id", ""))
        folder = _run_dir(run_id)
        if folder is None:
            return _error("Unknown run_id.", 404)
        end = {
            "ended_iso": _now_iso(),
            "reason": data.get("reason", "finished"),
            "notes": data.get("notes", ""),
            "client_time_ms": data.get("client_time_ms"),
        }
        with _file_lock:
            (folder / "end.json").write_text(
                json.dumps(end, indent=2), encoding="utf-8")
        return jsonify({"ok": True, "run_id": run_id})

    # -- One protocol step ----------------------------------------------------
    @bp.post("/api/dropbot/step")
    def dropbot_step():
        proxy = get_proxy()
        data = request.get_json(silent=True) or {}

        if not data.get("realtime_mode", False):
            return _error("Realtime Mode is OFF")
        if proxy is None:
            return _error("DropBot is not connected")

        try:
            channels = parse_channels(data.get("channels", []),
                                      int(proxy.number_of_channels))
            voltage = float(data.get("voltage", 100))
            frequency = float(data.get("frequency", 10000))
            duration = float(data.get("duration", 1))
            min_time = float(data.get("min_time", 0.1))
            fraction = float(data.get("arrival_fraction", 0.8))
            rise = float(data.get("rise_fraction", 0.10))
            settle = float(data.get("settle", 0.05))
            period = max(MIN_PERIOD_S, float(data.get("period", 0.025)))
        except (TypeError, ValueError) as error:
            return _error(str(error))

        if not (0 < duration <= MAX_STEP_S):
            return _error("Duration must be between 0 and %g s." % MAX_STEP_S)
        if voltage <= 0 or frequency <= 0:
            return _error("Voltage and frequency must be greater than 0.")
        if not (0 < fraction <= 1):
            return _error("Arrival level must be between 0 and 100%.")
        min_time = min(max(0.0, min_time), duration)

        rule = str(data.get("done_rule", "fixed")).lower()
        if rule not in ("fixed", "level", "plateau"):
            return _error("done_rule must be fixed, level or plateau.")
        log_readings = bool(data.get("log_capacitance", True))

        run_id = str(data.get("run_id") or "")
        if run_id and run_id in _stopped_runs:
            return _error("This run was stopped.", 409, end_reason="stopped")
        if not run_id:
            stop_event.clear()

        if not step_busy.acquire(blocking=False):
            return _error("Another step is still running.", 409)

        cancel_watchdog()
        readings = []
        arrived = False
        arrival_time = None
        end_reason = "max_time"
        rule_used = rule
        level_pf = None
        note = ""

        if rule == "level":
            level_pf = arrival_level_pf(channels, fraction)
            if level_pf is None:
                rule_used = "plateau"
                note = ("No empty/covered calibration for these electrodes; "
                        "used the plateau rule instead.")

        t_start_iso = _now_iso()
        run_info = _runs.get(run_id)
        try:
            apply_channels(proxy, channels, voltage, frequency)
            t_on = time.monotonic()
            t_start_run = (t_on - run_info["t0"]) if run_info else None
            next_tick = t_on
            longest_read = 0.0

            while True:
                elapsed = time.monotonic() - t_on
                remaining = duration - elapsed
                if stop_event.is_set():
                    end_reason = "stopped"
                    break
                if remaining <= 0:
                    end_reason = "fixed_done" if rule_used == "fixed" \
                        else "max_time"
                    break

                want_reading = log_readings or rule_used != "fixed"
                # Do not start a reading that would overrun the deadline.
                if want_reading and remaining > longest_read * 1.5:
                    before = time.monotonic()
                    value, _, _ = read_pf(proxy)
                    after = time.monotonic()
                    longest_read = max(longest_read, after - before)
                    readings.append((after - t_on, value))

                    if rule_used == "level" and _level_reached(
                            readings, level_pf, min_time):
                        arrived = True
                    elif rule_used == "plateau" and _plateau_reached(
                            readings, min_time, rise):
                        arrived = True
                    if arrived:
                        arrival_time = readings[-1][0]
                        end_reason = "arrived"
                        break

                next_tick += period
                now = time.monotonic()
                if next_tick < now:
                    next_tick = now
                wait = min(next_tick - now, duration - (now - t_on))
                if wait > 0 and stop_event.wait(wait):
                    end_reason = "stopped"
                    break

            if arrived and settle > 0:
                if stop_event.wait(min(settle, MAX_STEP_S)):
                    end_reason = "stopped"

            actual = time.monotonic() - t_on

            if end_reason == "stopped" or data.get("off_after", False):
                all_off(proxy)
            else:
                # Electrodes stay on for the next step; the watchdog
                # switches them off if no command follows.
                _arm_watchdog(get_proxy)

        except Exception as error:
            try:
                all_off(proxy)
            except Exception:
                pass
            print("Step error:", repr(error))
            return _error(str(error), 500)
        finally:
            step_busy.release()

        values = [c for _, c in readings]
        summary = {
            "run_id": run_id,
            "step_index": data.get("step_index"),
            "label": data.get("label", ""),
            "channels": _channel_key(channels),
            "voltage": voltage,
            "frequency": frequency,
            "done_rule_requested": rule,
            "done_rule_used": rule_used,
            "duration_requested_s": duration,
            "min_time_s": min_time,
            "level_pf": level_pf,
            "t_start_iso": t_start_iso,
            "t_start_run_s": t_start_run,
            "actual_duration_s": round(actual, 4),
            "arrived": arrived,
            "arrival_time_s": (round(arrival_time, 4)
                               if arrival_time is not None else None),
            "end_reason": end_reason,
            "n_readings": len(values),
            "c_first_pf": values[0] if values else None,
            "c_last_pf": values[-1] if values else None,
            "c_max_pf": max(values) if values else None,
            "client_time_ms": data.get("client_time_ms"),
        }

        folder = _run_dir(run_id)
        if folder is not None:
            _append_csv(folder / "steps.csv", STEP_FIELDS, [summary])
            if readings:
                _append_csv(folder / "readings.csv", READING_FIELDS, [
                    {
                        "run_id": run_id,
                        "step_index": data.get("step_index"),
                        "t_run_s": (round(t_start_run + t, 4)
                                    if t_start_run is not None else None),
                        "t_step_s": round(t, 4),
                        "capacitance_pf": round(c, 4),
                    }
                    for t, c in readings
                ])

        response = dict(summary)
        response.update({
            "ok": True,
            "note": note,
            "capacitance_method": capacitance_method(),
            "readings": [[round(t, 4), round(c, 3)] for t, c in readings],
        })
        return jsonify(response)

    # -- Calibration ---------------------------------------------------------
    @bp.post("/api/dropbot/calibrate")
    def dropbot_calibrate():
        proxy = get_proxy()
        data = request.get_json(silent=True) or {}

        if not data.get("realtime_mode", False):
            return _error("Realtime Mode is OFF")
        if proxy is None:
            return _error("DropBot is not connected")
        state = str(data.get("state", "")).lower()
        if state not in ("empty", "covered"):
            return _error("state must be empty or covered.")
        try:
            channels = parse_channels(data.get("channels", []),
                                      int(proxy.number_of_channels))
            voltage = float(data.get("voltage", 100))
            frequency = float(data.get("frequency", 10000))
            n = int(data.get("n", 20))
        except (TypeError, ValueError) as error:
            return _error(str(error))
        n = min(max(n, 5), 200)

        if not step_busy.acquire(blocking=False):
            return _error("A protocol step is running.", 409)
        cancel_watchdog()
        try:
            apply_channels(proxy, channels, voltage, frequency)
            time.sleep(0.15)
            mean, std, _ = read_pf(proxy, n)
        except Exception as error:
            print("Calibration error:", repr(error))
            return _error(str(error), 500)
        finally:
            try:
                all_off(proxy)
            except Exception:
                pass
            step_busy.release()

        key = _channel_key(channels)
        store = load_calibration()
        entry = store.setdefault(key, {})
        entry[state] = {
            "mean_pf": mean, "std_pf": std, "n": n,
            "voltage": voltage, "frequency": frequency,
            "measured_iso": _now_iso(),
        }
        save_calibration(store)

        result = {"ok": True, "channels": channels, "state": state,
                  "mean_pf": mean, "std_pf": std, "n": n,
                  "capacitance_method": capacitance_method()}
        if "empty" in entry and "covered" in entry:
            step = entry["covered"]["mean_pf"] - entry["empty"]["mean_pf"]
            noise = max(entry["covered"]["std_pf"],
                        entry["empty"]["std_pf"])
            result["step_pf"] = step
            result["noise_pf"] = noise
            result["step_over_noise"] = (step / noise) if noise > 0 else None
        return jsonify(result)

    @bp.get("/api/dropbot/calibration")
    def dropbot_calibration():
        return jsonify({"ok": True, "calibration": load_calibration()})

    # -- Read the electrodes that are on, without switching anything ----------
    @bp.post("/api/dropbot/capacitance/inplace")
    def capacitance_inplace():
        proxy = get_proxy()
        if proxy is None:
            return _error("DropBot is not connected")
        data = request.get_json(silent=True) or {}
        try:
            n = min(max(int(data.get("n", 10)), 1), 200)
        except (TypeError, ValueError):
            return _error("n must be a number.")
        try:
            mean, std, values = read_pf(proxy, n)
        except Exception as error:
            print("In-place capacitance error:", repr(error))
            return _error(str(error), 500)
        return jsonify({"ok": True, "mean_pf": mean, "std_pf": std,
                        "n": n, "values_pf": values,
                        "capacitance_method": capacitance_method()})

    return bp
