"""Phase 1 experiment: one droplet, transport only, two sensors.

What this adds to the old interface (port 5001)
-----------------------------------------------
* Calibration of BOTH sensors for one electrode in three states
  (empty, partial, full): capacitance in pF and vision coverage (the
  fraction of the electrode's pixels that differ from the empty-chip
  picture).  Both are then normalised: 0 = empty, 1 = full.
* Five controllers that run the same path:
    vision       advance when the camera says the droplet arrived
    capacitance  advance when the capacitance says it arrived
    fusion_or    advance when EITHER sensor says yes
    fusion_and   advance when BOTH say yes; anything else is "Failed"
    gated        both yes -> Confirmed; one yes + one no -> Uncertain
                 (freeze, re-check, recover); both no -> Failed (recover)
* A bounded recovery sequence, the same for every controller:
    recheck (only after Uncertain) -> fast_switch -> back_and_forth
    -> reroute -> flag and stop.
* One folder per run in experiments/phase1/ with the settings, the live
  table, every sensor sample, every electrode command and the video.

How a hop is checked
--------------------
Only the target electrode is on, so the capacitance reading belongs to
that one electrode.  The browser sends the camera coverage of every
electrode a few times per second (POST /api/phase1/vision); the timing and
the decision are made here, on the computer that talks to the DropBot.

Nothing here was tested on real hardware by its author.  Start with the
calibration of one electrode.
"""

import csv
import json
import os
import re
import subprocess
import threading
import time
import uuid
from collections import deque
from datetime import datetime
from pathlib import Path

import numpy as np

from ewod_runner import (
    all_off,
    apply_channels,
    cancel_watchdog,
    capacitance_method,
    dropbot_lock,
    read_pf,
    step_busy,
    stop_event,
)

BASE_DIR = Path(__file__).resolve().parent
P1_DIR = BASE_DIR / "experiments" / "phase1"
CAL_FILE = P1_DIR / "calibration.json"
LIMITS_FILE = BASE_DIR / "config" / "limits.json"

CONTROLLERS = ("vision", "capacitance", "fusion_or", "fusion_and", "gated")
NEEDS_VISION = ("vision", "fusion_or", "fusion_and", "gated")
NEEDS_CAP = ("capacitance", "fusion_or", "fusion_and", "gated")
CAL_STATES = ("empty", "partial", "full")
IN_PLACE_STEPS = ("recheck", "fast_switch", "back_and_forth")

VISION_STALE_S = 1.0     # a camera value older than this is "no data"
K_CAP = 3                # capacitance readings in a row that must say yes
K_VIS = 2                # camera frames in a row that must say yes
MAX_HOP_S = 30.0
MAX_PATH = 200
MAX_REROUTES = 3

DEFAULTS = {
    "voltage": 140.0,
    "frequency": 10000.0,
    "min_time": 0.2,           # s, never advance before this
    "max_time": 3.0,           # s, give up waiting after this
    "cap_threshold": 0.8,      # normalised: 0 = empty, 1 = full
    "vision_threshold": 0.8,
    "period": 0.05,            # s between sensor samples
    "recheck_s": 1.0,
    "recovery_watch_s": 2.0,   # s to watch after each recovery step
    "pulse_ms": 40.0,          # fast_switch: time on each electrode
    "pulse_count": 6,
    "rock_s": 0.4,             # back_and_forth: time back on the source
    "settle_s": 0.2,           # hold the last electrode before all off
}

ROW_FIELDS = [
    "row", "t_s", "hop", "source", "target", "vision_cov", "vision_norm",
    "cap_pf", "cap_norm", "vision_yes", "cap_yes", "state", "recovery_step",
    "watch_s", "controller", "note",
]
SAMPLE_FIELDS = ["t_s", "hop", "target", "phase", "cap_pf", "cap_norm",
                 "vision_cov", "vision_norm", "vision_age_s"]
COMMAND_FIELDS = ["t_s", "hop", "channels_on", "voltage", "frequency", "why"]

_file_lock = threading.Lock()


def _now_iso():
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def _max_voltage():
    try:
        return float(json.loads(LIMITS_FILE.read_text())["max_voltage_vrms"])
    except Exception:
        return 145.0


def _append_csv(path, fields, rows):
    with _file_lock:
        new = not path.exists()
        with path.open("a", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=fields,
                                    extrasaction="ignore")
            if new:
                writer.writeheader()
            for row in rows:
                writer.writerow(row)


def _round(value, digits=4):
    return None if value is None else round(float(value), digits)


# ---------------------------------------------------------------------------
# Camera coverage, sent by the browser
# ---------------------------------------------------------------------------

class VisionStore:
    """Latest camera coverage per DropBot channel."""

    def __init__(self):
        self._lock = threading.Lock()
        self._frames = deque(maxlen=64)     # (seq, monotonic time, {ch: cov})
        self._seq = 0

    def push(self, coverage):
        clean = {}
        for key, value in (coverage or {}).items():
            try:
                clean[int(key)] = float(value)
            except (TypeError, ValueError):
                continue
        with self._lock:
            self._seq += 1
            self._frames.append((self._seq, time.monotonic(), clean))
        return len(clean)

    def age_s(self):
        with self._lock:
            if not self._frames:
                return None
            return time.monotonic() - self._frames[-1][1]

    def recent(self, channel, count, since=None):
        """Up to `count` newest fresh frames for a channel, oldest first.

        Each item is (seq, age_s, coverage).  Frames taken before `since`
        (a monotonic time) are left out, so a value from before the
        electrode was switched on is never used.
        """
        now = time.monotonic()
        out = []
        with self._lock:
            for seq, t, cov in reversed(self._frames):
                if now - t > VISION_STALE_S or (since is not None
                                                and t < since):
                    break
                if channel in cov:
                    out.append((seq, now - t, cov[channel]))
                    if len(out) >= count:
                        break
        return out[::-1]


# ---------------------------------------------------------------------------
# Calibration: empty / partial / full, for both sensors
# ---------------------------------------------------------------------------

def load_cal():
    with _file_lock:
        try:
            return json.loads(CAL_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}


def save_cal(data):
    with _file_lock:
        CAL_FILE.parent.mkdir(parents=True, exist_ok=True)
        CAL_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")


def _pair(entry, key):
    """(empty, full) of one quantity, or None when not usable."""
    try:
        lo = entry["empty"][key]
        hi = entry["full"][key]
    except (KeyError, TypeError):
        return None
    if lo is None or hi is None or not hi > lo:
        return None
    return float(lo), float(hi)


def cal_levels(cal, channel):
    """Empty and full level of both sensors for one channel.

    Uses the channel's own calibration; a sensor that was not calibrated
    on this channel uses the average of the channels that were.
    """
    out = {"cap": None, "vis": None, "cap_source": None, "vis_source": None}
    own = cal.get(str(channel), {})
    for name, key in (("cap", "cap_pf_mean"), ("vis", "vision_mean")):
        pair = _pair(own, key)
        if pair:
            out[name], out[name + "_source"] = pair, "own"
            continue
        pairs = [p for p in (_pair(e, key) for e in cal.values()) if p]
        if pairs:
            out[name] = (float(np.mean([p[0] for p in pairs])),
                         float(np.mean([p[1] for p in pairs])))
            out[name + "_source"] = "average of %d" % len(pairs)
    return out


def normalise(value, pair):
    if value is None or pair is None:
        return None
    return (float(value) - pair[0]) / (pair[1] - pair[0])


# ---------------------------------------------------------------------------
# Decisions
# ---------------------------------------------------------------------------

def decide(controller, vision_yes, cap_yes):
    """True when this controller would advance.  None counts as no."""
    v, c = bool(vision_yes), bool(cap_yes)
    if controller == "vision":
        return v
    if controller == "capacitance":
        return c
    if controller == "fusion_or":
        return v or c
    return v and c                      # fusion_and, gated


def classify_timeout(controller, vision_yes, cap_yes):
    """State of a hop that was not confirmed in time."""
    if controller == "gated" and bool(vision_yes) != bool(cap_yes):
        return "Uncertain"
    return "Failed"


# ---------------------------------------------------------------------------
# Neighbour map of the chip (for reroute)
# ---------------------------------------------------------------------------

def load_neighbours():
    """{channel: set of neighbouring channels}, or {} when unavailable."""
    try:
        from ewod.chip import Chip
        chip = Chip.from_svg()
    except Exception as error:
        print("Phase 1: no chip neighbour map, reroute is off:", repr(error))
        return {}
    graph = {}
    for electrode in chip.electrodes.values():
        for channel in electrode.channels:
            near = graph.setdefault(int(channel), set())
            for other in electrode.neighbors:
                near.update(int(c) for c in chip.electrodes[other].channels)
    return graph


def route(graph, start, goal, avoid=()):
    """Shortest list of channels from start to goal, or None."""
    blocked = set(avoid) - {start, goal}
    previous = {start: None}
    queue = deque([start])
    while queue:
        current = queue.popleft()
        if current == goal:
            path = [goal]
            while previous[path[-1]] is not None:
                path.append(previous[path[-1]])
            return path[::-1]
        for nxt in sorted(graph.get(current, ())):
            if nxt not in previous and nxt not in blocked:
                previous[nxt] = current
                queue.append(nxt)
    return None


# ---------------------------------------------------------------------------
# The experiment engine
# ---------------------------------------------------------------------------

class Phase1Error(ValueError):
    pass


class Phase1Engine:

    def __init__(self, get_proxy, neighbours=None, base_dir=None):
        self.get_proxy = get_proxy
        self.vision = VisionStore()
        self.base_dir = Path(base_dir) if base_dir else P1_DIR
        self._neighbours = neighbours
        self._lock = threading.Lock()
        self.run = None                 # the current or last run
        self._thread = None

    # -- helpers -----------------------------------------------------------
    def neighbours(self):
        if self._neighbours is None:
            self._neighbours = load_neighbours()
        return self._neighbours

    def is_running(self):
        return bool(self.run and self.run["running"])

    # -- calibration ---------------------------------------------------------
    def calibrate(self, channel, state, voltage, frequency, n=30):
        """Switch ONE electrode on and record both sensors."""
        proxy = self.get_proxy()
        if proxy is None:
            raise Phase1Error("DropBot is not connected")
        if state not in CAL_STATES:
            raise Phase1Error("state must be empty, partial or full.")
        channel = int(channel)
        if not 0 <= channel < int(proxy.number_of_channels):
            raise Phase1Error("Invalid DropBot channel: %s" % channel)
        self._check_drive(voltage, frequency)
        n = min(max(int(n), 5), 200)
        if not step_busy.acquire(blocking=False):
            raise Phase1Error("A step or run is in progress. Press Stop first.")
        cancel_watchdog()
        caps, frames = [], {}
        try:
            apply_channels(proxy, [channel], voltage, frequency)
            time.sleep(0.3)
            t_on = time.monotonic()
            for _ in range(n):
                value, _, _ = read_pf(proxy)
                caps.append(value)
                for seq, _, cov in self.vision.recent(channel, 4, since=t_on):
                    frames[seq] = cov
                time.sleep(0.03)
        finally:
            try:
                all_off(proxy)
            finally:
                step_busy.release()

        vis = list(frames.values())
        record = {
            "cap_pf_mean": float(np.mean(caps)),
            "cap_pf_std": float(np.std(caps, ddof=1)),
            "n_cap": len(caps),
            "vision_mean": float(np.mean(vis)) if vis else None,
            "vision_std": (float(np.std(vis, ddof=1))
                           if len(vis) > 1 else None),
            "n_vision": len(vis),
            "voltage": voltage, "frequency": frequency,
            "capacitance_method": capacitance_method(),
            "measured": _now_iso(),
        }
        cal = load_cal()
        cal.setdefault(str(channel), {})[state] = record
        save_cal(cal)
        return {"channel": channel, "state": state, "record": record,
                "summary": cal_summary(cal.get(str(channel), {}))}

    # -- is the DropBot's own capacitance meter working? ---------------------
    def meter_test(self, n=10):
        """Read the DropBot's built-in test capacitors (10, 100, 470 pF).

        No electrode is switched on, so the chip is not involved.  If these
        read correctly, the meter and this software are fine and a flat
        reading on the chip comes from the chip's wiring (the current from
        the top plate does not return through the meter).
        """
        proxy = self.get_proxy()
        if proxy is None:
            raise Phase1Error("DropBot is not connected")
        if not step_busy.acquire(blocking=False):
            raise Phase1Error("A step or run is in progress. Press Stop first.")
        cancel_watchdog()
        rows = []
        try:
            with dropbot_lock:
                all_off(proxy)
                proxy.voltage = 100
                proxy.hv_output_enabled = True
                proxy.hv_output_selected = True
                # Values of the built-in capacitors, from the DropBot
                # library (dropbot/core.py): 10, 100 and 470 pF.
                for index, nominal in ((-1, 0.0), (0, 10.0), (1, 100.0),
                                       (2, 470.0)):
                    proxy.select_on_board_test_capacitor(index)
                    time.sleep(0.05)
                    mean, std, _ = read_pf(proxy, n)
                    rows.append({"nominal_pf": nominal, "mean_pf": mean,
                                 "std_pf": std})
        finally:
            try:
                with dropbot_lock:
                    proxy.select_on_board_test_capacitor(-1)
                    all_off(proxy)
            finally:
                step_busy.release()
        base = rows[0]["mean_pf"]
        ok = all(0.7 * r["nominal_pf"] <= r["mean_pf"] - base
                 <= 1.3 * r["nominal_pf"] for r in rows[1:])
        return {"rows": rows, "meter_ok": ok,
                "capacitance_method": capacitance_method()}

    # -- starting a run --------------------------------------------------------
    @staticmethod
    def _check_drive(voltage, frequency):
        if not 0 < voltage <= _max_voltage():
            raise Phase1Error("Voltage must be between 0 and %g."
                              % _max_voltage())
        if not 100 <= frequency <= 10000:
            raise Phase1Error("Frequency must be between 100 and 10000 Hz.")

    def start(self, request):
        proxy = self.get_proxy()
        if proxy is None:
            raise Phase1Error("DropBot is not connected")
        if self.is_running():
            raise Phase1Error("A Phase 1 run is already in progress.")

        controller = str(request.get("controller", "gated"))
        if controller not in CONTROLLERS:
            raise Phase1Error("controller must be one of: "
                              + ", ".join(CONTROLLERS))
        s = dict(DEFAULTS)
        for key in DEFAULTS:
            if request.get(key) is not None:
                try:
                    s[key] = float(request[key])
                except (TypeError, ValueError):
                    raise Phase1Error("%s must be a number." % key)
        s["pulse_count"] = int(min(max(s["pulse_count"], 1), 50))
        s["period"] = min(max(s["period"], 0.02), 1.0)
        s["pulse_ms"] = min(max(s["pulse_ms"], 5.0), 2000.0)
        self._check_drive(s["voltage"], s["frequency"])
        if not 0 < s["max_time"] <= MAX_HOP_S:
            raise Phase1Error("Max time must be between 0 and %g s."
                              % MAX_HOP_S)
        s["min_time"] = min(max(0.0, s["min_time"]), s["max_time"])
        for key in ("recheck_s", "recovery_watch_s", "rock_s", "settle_s"):
            s[key] = min(max(0.0, s[key]), MAX_HOP_S)
        for key in ("cap_threshold", "vision_threshold"):
            if not 0 < s[key] <= 1.5:
                raise Phase1Error("%s must be between 0 and 1.5." % key)

        n_channels = int(proxy.number_of_channels)
        try:
            path = [int(c) for c in request.get("path", [])]
            laps = min(max(int(request.get("laps", 1)), 1), 50)
        except (TypeError, ValueError):
            raise Phase1Error("The path must be a list of channel numbers.")
        if len(path) < 2:
            raise Phase1Error("The path needs at least two electrodes: "
                              "where the droplet is now, then where it goes.")
        bad = [c for c in path if not 0 <= c < n_channels]
        if bad:
            raise Phase1Error("Invalid DropBot channels: %s" % bad)
        if any(a == b for a, b in zip(path, path[1:])):
            raise Phase1Error("The path repeats an electrode twice in a row.")
        full_path = list(path)
        for lap in range(1, laps):
            leg = path[::-1] if lap % 2 else path
            full_path += leg[1:]
        if len(full_path) > MAX_PATH:
            raise Phase1Error("The path is too long (%d hops)."
                              % (len(full_path) - 1))

        # Each sensor the controller relies on must be calibrated and alive.
        cal = load_cal()
        problems = []
        for channel in sorted(set(full_path[1:])):
            levels = cal_levels(cal, channel)
            if controller in NEEDS_CAP and levels["cap"] is None:
                problems.append("capacitance")
            if controller in NEEDS_VISION and levels["vis"] is None:
                problems.append("vision")
        if problems:
            raise Phase1Error(
                "No usable empty + full calibration for: %s. Calibrate at "
                "least one electrode in both states first (full must read "
                "higher than empty)." % ", ".join(sorted(set(problems))))
        if controller in NEEDS_VISION:
            age = self.vision.age_s()
            if age is None or age > VISION_STALE_S:
                raise Phase1Error(
                    "No live camera coverage is arriving. Start the camera, "
                    "capture the empty chip and switch Vision on.")

        case = re.sub(r"[^A-Za-z0-9-]+", "-",
                      str(request.get("case", "normal"))).strip("-") or "case"
        label = re.sub(r"[^A-Za-z0-9-]+", "-",
                       str(request.get("label", ""))).strip("-")[:32]
        run_id = "_".join(part for part in (
            datetime.now().strftime("%Y%m%dT%H%M%S"), label, controller,
            case[:24], uuid.uuid4().hex[:4]) if part)
        folder = self.base_dir / run_id
        folder.mkdir(parents=True, exist_ok=True)
        meta = {
            "run_id": run_id, "started": _now_iso(),
            "controller": controller, "case": request.get("case", "normal"),
            "notes": request.get("notes", ""),
            "label": label, "conditions": clean_conditions(
                request.get("conditions")),
            "path": path, "laps": laps, "full_path": full_path,
            "settings": s, "k_cap": K_CAP, "k_vis": K_VIS,
            "vision_stale_s": VISION_STALE_S,
            "calibration": cal, "git_commit": _git_commit(),
        }
        (folder / "meta.json").write_text(json.dumps(meta, indent=2),
                                          encoding="utf-8")

        if not step_busy.acquire(blocking=False):
            raise Phase1Error("A step or run is in progress. Press Stop first.")
        cancel_watchdog()
        stop_event.clear()
        run = {
            "run_id": run_id, "folder": folder, "controller": controller,
            "settings": s, "path": full_path, "cal": cal,
            "rows": [], "running": True, "result": None, "message": "",
            "t0": time.monotonic(), "hop": 0, "target": None,
            "state": "Starting", "recovery": {},
        }
        self.run = run
        self._thread = threading.Thread(target=self._run, args=(run, proxy),
                                        daemon=True)
        self._thread.start()
        return {"run_id": run_id, "folder": str(folder),
                "hops": len(full_path) - 1}

    def stop(self):
        stop_event.set()
        all_off(self.get_proxy())

    def join(self, timeout=None):
        if self._thread is not None:
            self._thread.join(timeout)

    # -- the run -------------------------------------------------------------
    def _run(self, run, proxy):
        result, message = "error", ""
        path = run["path"]
        avoid = set()
        reroutes = 0
        confirmed = 0
        i = 0
        try:
            while i < len(path) - 1:
                if stop_event.is_set():
                    result = "stopped"
                    break
                source, target = path[i], path[i + 1]
                run["hop"] += 1
                run["target"] = target
                outcome, last = self._hop(run, proxy, source, target)
                if outcome == "confirmed":
                    confirmed += 1
                    i += 1
                    continue
                if outcome == "stopped":
                    result = "stopped"
                    break

                # In-place recovery did not help: try another way round.
                new_path = None
                if i + 2 < len(path) and reroutes < MAX_REROUTES:
                    new_path = route(self.neighbours(), source, path[i + 2],
                                     avoid | {target})
                if new_path is None:
                    self._row(run, source, target, last, "Flagged", "flag",
                              "no other path; run stopped for a person "
                              "to look")
                    result = "flagged"
                    message = ("Hop %d (ch %s -> ch %s) could not be "
                               "confirmed." % (run["hop"], source, target))
                    break
                reroutes += 1
                avoid.add(target)
                self._count(run, "reroute", None)
                # Pull the droplet back onto the source before leaving.
                self._on(run, proxy, [source], "reroute: back to source")
                if stop_event.wait(run["settings"]["rock_s"]):
                    result = "stopped"
                    break
                self._row(run, source, target, last, last["state"],
                          "reroute", "new path: " + " > ".join(
                              str(c) for c in new_path))
                path[i:i + 3] = new_path
            else:
                result = "completed"
            if result == "completed":
                stop_event.wait(run["settings"]["settle_s"])
        except Exception as error:      # hardware or file error
            message = repr(error)
            print("Phase 1 run error:", message)
        finally:
            try:
                all_off(proxy)
            except Exception as error:
                print("Phase 1 shutdown error:", repr(error))
            step_busy.release()
            end = {
                "ended": _now_iso(), "result": result, "message": message,
                "duration_s": round(time.monotonic() - run["t0"], 3),
                "hops_planned": len(run["path"]) - 1,
                "hops_confirmed": confirmed, "reroutes": reroutes,
                "recovery": run["recovery"],
                "capacitance_method": capacitance_method(),
            }
            try:
                (run["folder"] / "end.json").write_text(
                    json.dumps(end, indent=2), encoding="utf-8")
            except OSError as error:
                print("Phase 1 log error:", repr(error))
            run.update(result=result, message=message, state=result,
                       running=False)

    def _hop(self, run, proxy, source, target):
        """Move one electrode.  Returns (outcome, last watch)."""
        s = run["settings"]
        controller = run["controller"]
        self._on(run, proxy, [target], "move")
        watch = self._watch(run, proxy, target, s["min_time"], s["max_time"],
                            "move")
        if watch["stopped"]:
            return "stopped", watch
        if watch["advance"]:
            self._row(run, source, target, watch, "Confirmed", "", "")
            return "confirmed", watch
        state = classify_timeout(controller, watch["vision_yes"],
                                 watch["cap_yes"])
        self._row(run, source, target, watch, state, "",
                  "not confirmed in %.2f s" % s["max_time"])

        # recheck only makes sense when the sensors disagree.
        steps = IN_PLACE_STEPS if state == "Uncertain" else IN_PLACE_STEPS[1:]
        for name in steps:
            if name == "recheck":
                span = s["recheck_s"]           # target stays on; look again
            elif name == "fast_switch":
                for _ in range(int(s["pulse_count"])):
                    self._on(run, proxy, [source], "fast_switch")
                    if stop_event.wait(s["pulse_ms"] / 1000.0):
                        break
                    self._on(run, proxy, [target], "fast_switch")
                    if stop_event.wait(s["pulse_ms"] / 1000.0):
                        break
                span = s["recovery_watch_s"]
            else:                                # back_and_forth
                self._on(run, proxy, [source], "back_and_forth")
                stop_event.wait(s["rock_s"])
                self._on(run, proxy, [target], "back_and_forth")
                span = s["recovery_watch_s"]
            watch = self._watch(run, proxy, target, 0.0, span, name)
            if watch["stopped"]:
                return "stopped", watch
            if watch["advance"]:
                self._count(run, name, True)
                self._row(run, source, target, watch, "Confirmed", name,
                          "recovered")
                return "confirmed", watch
            self._count(run, name, False)
            state = classify_timeout(controller, watch["vision_yes"],
                                     watch["cap_yes"])
            self._row(run, source, target, watch, state, name,
                      "not resolved")
        watch["state"] = state
        return "exhausted", watch

    def _watch(self, run, proxy, target, min_time, max_time, phase):
        """Sample both sensors until the controller advances or time is up."""
        s = run["settings"]
        levels = cal_levels(run["cal"], target)
        t_start = time.monotonic()
        cap_tail = deque(maxlen=K_CAP)
        samples = []
        out = {"advance": False, "stopped": False, "state": None}
        while True:
            if stop_event.is_set():
                out["stopped"] = True
                break
            cap_pf, _, _ = read_pf(proxy)
            cap_norm = normalise(cap_pf, levels["cap"])
            cap_tail.append(cap_norm)
            cap_yes = None
            if cap_norm is not None:
                cap_yes = (len(cap_tail) == K_CAP and all(
                    c >= s["cap_threshold"] for c in cap_tail))

            frames = self.vision.recent(target, K_VIS, since=t_start)
            vis_cov = frames[-1][2] if frames else None
            vis_age = frames[-1][1] if frames else None
            vis_norm = normalise(vis_cov, levels["vis"])
            vis_yes = None
            if frames and levels["vis"] is not None:
                vis_yes = (len(frames) == K_VIS and all(
                    normalise(f[2], levels["vis"]) >= s["vision_threshold"]
                    for f in frames))

            elapsed = time.monotonic() - t_start
            out.update(cap_pf=cap_pf, cap_norm=cap_norm, cap_yes=cap_yes,
                       vision_cov=vis_cov, vision_norm=vis_norm,
                       vision_yes=vis_yes, watch_s=elapsed,
                       vision_age_s=vis_age)
            samples.append({
                "t_s": round(time.monotonic() - run["t0"], 4),
                "hop": run["hop"], "target": target, "phase": phase,
                "cap_pf": _round(cap_pf), "cap_norm": _round(cap_norm),
                "vision_cov": _round(vis_cov), "vision_norm": _round(vis_norm),
                "vision_age_s": _round(vis_age, 3),
            })
            if elapsed >= min_time and decide(run["controller"], vis_yes,
                                              cap_yes):
                out["advance"] = True
                break
            if elapsed >= max_time:
                break
            if stop_event.wait(s["period"]):
                out["stopped"] = True
                break
        _append_csv(run["folder"] / "samples.csv", SAMPLE_FIELDS, samples)
        return out

    # -- logging -----------------------------------------------------------
    def _on(self, run, proxy, channels, why):
        s = run["settings"]
        apply_channels(proxy, channels, s["voltage"], s["frequency"])
        _append_csv(run["folder"] / "commands.csv", COMMAND_FIELDS, [{
            "t_s": round(time.monotonic() - run["t0"], 4), "hop": run["hop"],
            "channels_on": " ".join(str(c) for c in channels),
            "voltage": s["voltage"], "frequency": s["frequency"], "why": why,
        }])

    @staticmethod
    def _count(run, step, success):
        entry = run["recovery"].setdefault(step, {"tried": 0, "worked": 0})
        entry["tried"] += 1
        if success:
            entry["worked"] += 1

    def _row(self, run, source, target, watch, state, recovery_step, note):
        if watch.get("vision_yes") is None:
            note = (note + "; " if note else "") + "no camera value"
        if watch.get("cap_yes") is None:
            note = (note + "; " if note else "") + "no capacitance calibration"
        row = {
            "row": len(run["rows"]),
            "t_s": round(time.monotonic() - run["t0"], 3),
            "hop": run["hop"], "source": source, "target": target,
            "vision_cov": _round(watch.get("vision_cov")),
            "vision_norm": _round(watch.get("vision_norm"), 3),
            "cap_pf": _round(watch.get("cap_pf")),
            "cap_norm": _round(watch.get("cap_norm"), 3),
            "vision_yes": watch.get("vision_yes"),
            "cap_yes": watch.get("cap_yes"),
            "state": state, "recovery_step": recovery_step,
            "watch_s": _round(watch.get("watch_s"), 3),
            "controller": run["controller"], "note": note,
        }
        run["state"] = state
        run["rows"].append(row)
        _append_csv(run["folder"] / "table.csv", ROW_FIELDS, [row])

    def status(self, since=0):
        run = self.run
        age = self.vision.age_s()
        out = {"vision_age_s": _round(age, 2),
               "vision_live": age is not None and age <= VISION_STALE_S,
               "running": False, "run_id": None, "rows": []}
        if run:
            out.update(running=run["running"], run_id=run["run_id"],
                       folder=str(run["folder"]), result=run["result"],
                       message=run["message"], state=run["state"],
                       hop=run["hop"], hops=len(run["path"]) - 1,
                       target=run["target"], controller=run["controller"],
                       rows=run["rows"][max(0, int(since)):])
        return out


def cal_summary(entry):
    """Is the step between empty and full big enough to use?"""
    out = {}
    for name, mean, std in (("cap", "cap_pf_mean", "cap_pf_std"),
                            ("vision", "vision_mean", "vision_std")):
        try:
            step = entry["full"][mean] - entry["empty"][mean]
            noise = max(entry["full"][std] or 0, entry["empty"][std] or 0)
        except (KeyError, TypeError):
            continue
        out[name + "_step"] = step
        out[name + "_step_over_noise"] = (step / noise) if noise > 0 else None
    return out


def clean_conditions(raw):
    """Run conditions typed in the panel (gap, film, liquid ...).

    Kept as plain text or numbers so meta.json stays easy to read.
    """
    out = {}
    if not isinstance(raw, dict):
        return out
    for key, value in list(raw.items())[:30]:
        key = re.sub(r"[^A-Za-z0-9_]+", "_", str(key))[:40]
        if isinstance(value, bool) or value is None:
            out[key] = value
        elif isinstance(value, (int, float)):
            out[key] = value
        else:
            out[key] = str(value)[:200]
    return out


FORM_FILE_NAME = "last_form.json"


def load_form(base_dir):
    """The panel values from last time, so the page can fill them in again."""
    try:
        data = json.loads((Path(base_dir) / FORM_FILE_NAME)
                          .read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_form(base_dir, raw):
    out = {}
    if isinstance(raw, dict):
        for key, value in list(raw.items())[:60]:
            if not re.fullmatch(r"p1-[a-z0-9-]{1,30}", str(key)):
                continue
            out[str(key)] = value if isinstance(value, bool) \
                else str(value)[:300]
    folder = Path(base_dir)
    folder.mkdir(parents=True, exist_ok=True)
    with _file_lock:
        (folder / FORM_FILE_NAME).write_text(json.dumps(out, indent=2),
                                             encoding="utf-8")
    return out


GITHUB_MAX_FILE_BYTES = 50 * 1024 * 1024   # GitHub refuses files near 100 MB


def _git(args, cwd, timeout=60):
    """Run one git command. Returns (exit code, text it printed)."""
    env = dict(os.environ)
    env["GIT_TERMINAL_PROMPT"] = "0"       # never wait for a typed password
    try:
        done = subprocess.run(["git"] + list(args), cwd=str(cwd), env=env,
                              stdout=subprocess.PIPE,
                              stderr=subprocess.STDOUT, timeout=timeout)
    except subprocess.TimeoutExpired:
        return 124, "git %s took longer than %d s" % (args[0], timeout)
    except OSError as error:
        return 127, "git could not be started: %s" % error
    return done.returncode, done.stdout.decode("utf-8", "replace").strip()


def _git_save(repo, files, message, push=True):
    """Commit only these files, then upload the branch to GitHub.

    Anything else that is changed or staged in the project is left as it is.
    """
    code, text = _git(["add", "--"] + files, repo)
    if code:
        raise Phase1Error("git add failed: %s" % text[-300:])
    code, _ = _git(["diff", "--cached", "--quiet", "--"] + files, repo)
    committed = False
    if code == 1:                           # something new to save
        code, text = _git(["commit", "-m", message, "--only", "--"] + files,
                          repo)
        if code:
            raise Phase1Error("git commit failed: %s" % text[-300:])
        committed = True
    _, commit = _git(["rev-parse", "--short", "HEAD"], repo)
    _, branch = _git(["rev-parse", "--abbrev-ref", "HEAD"], repo)
    result = {"committed": committed, "commit": commit, "branch": branch,
              "files": len(files), "pushed": False, "repo_url": None,
              "push_error": None}
    if not push:
        return result
    code, text = _git(["push", "origin", "HEAD"], repo, timeout=180)
    if code:
        result["push_error"] = text[-300:]
        return result
    result["pushed"] = True
    code, remote = _git(["remote", "get-url", "origin"], repo)
    match = re.search(r"github\.com[:/](.+?)(?:\.git)?$", remote) \
        if code == 0 else None
    if match:
        result["repo_url"] = "https://github.com/%s/tree/%s" % (
            match.group(1), branch)
    return result


def git_save_run(folder, repo_dir=None, push=True):
    """Save one run folder in git and upload it to GitHub."""
    repo = Path(repo_dir or BASE_DIR).resolve()
    folder = Path(folder).resolve()
    try:
        rel = folder.relative_to(repo)
    except ValueError:
        raise Phase1Error("The run folder is not inside the project folder.")
    files, skipped = [], []
    for item in sorted(folder.rglob("*")):
        if not item.is_file():
            continue
        name = item.relative_to(repo).as_posix()
        if item.stat().st_size > GITHUB_MAX_FILE_BYTES:
            skipped.append(name)
        else:
            files.append(name)
    if not files:
        raise Phase1Error("The run folder has no files to save.")
    result = _git_save(repo, files, "Phase 1 run %s" % folder.name, push)
    result["skipped"] = skipped
    result["url"] = (result["repo_url"] + "/" + rel.as_posix()
                     if result["repo_url"] else None)
    return result


# The program files of the Phase 1 panel. "Save code to GitHub" saves these
# and nothing else (not the backups, not the new rig in ewod/).
CODE_FILES = [
    "app.py", "ewod_runner.py", "phase1.py", "phase1_report.py",
    "templates/index.html", "static/js/phase1.js", "static/js/ui-controls.js",
    "tests/test_phase1.py", "config/limits.json",
]


def git_save_code(repo_dir=None, push=True):
    """Save the Phase 1 program files in git and upload them to GitHub."""
    repo = Path(repo_dir or BASE_DIR).resolve()
    files = [name for name in CODE_FILES if (repo / name).is_file()]
    if not files:
        raise Phase1Error("No program files found to save.")
    message = "Phase 1 panel update %s" % datetime.now().strftime(
        "%Y-%m-%d %H:%M")
    result = _git_save(repo, files, message, push)
    result["url"] = result["repo_url"]
    return result


def _git_commit():
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"], cwd=str(BASE_DIR),
            stderr=subprocess.DEVNULL, timeout=3).decode().strip()
    except Exception:
        return None


# ---------------------------------------------------------------------------
# HTTP routes
# ---------------------------------------------------------------------------

def create_phase1(get_proxy):
    from flask import Blueprint, jsonify, request

    bp = Blueprint("phase1", __name__)
    engine = Phase1Engine(get_proxy)
    bp.engine = engine

    def fail(message, status=400):
        return jsonify({"ok": False, "error": str(message)}), status

    @bp.post("/api/phase1/vision")
    def p1_vision():
        data = request.get_json(silent=True) or {}
        return jsonify({"ok": True,
                        "channels": engine.vision.push(data.get("coverage"))})

    @bp.get("/api/phase1/calibration")
    def p1_calibration():
        cal = load_cal()
        return jsonify({"ok": True, "calibration": cal, "summary": {
            ch: cal_summary(entry) for ch, entry in cal.items()}})

    @bp.post("/api/phase1/calibration/clear")
    def p1_calibration_clear():
        """Forget the measurements of one channel, or of all channels."""
        data = request.get_json(silent=True) or {}
        if engine.is_running():
            return fail("A run is in progress. Press Stop first.")
        channel = data.get("channel")
        cal = {} if channel is None else load_cal()
        if channel is not None:
            cal.pop(str(channel), None)
        save_cal(cal)
        return jsonify({"ok": True})

    @bp.post("/api/phase1/calibrate")
    def p1_calibrate():
        data = request.get_json(silent=True) or {}
        if not data.get("realtime_mode", False):
            return fail("Realtime Mode is OFF")
        try:
            result = engine.calibrate(
                data.get("channel"), str(data.get("state", "")).lower(),
                float(data.get("voltage", DEFAULTS["voltage"])),
                float(data.get("frequency", DEFAULTS["frequency"])),
                int(data.get("n", 30)))
        except (Phase1Error, TypeError, ValueError) as error:
            return fail(error)
        except Exception as error:
            print("Phase 1 calibration error:", repr(error))
            return fail(error, 500)
        result["ok"] = True
        return jsonify(result)

    @bp.post("/api/phase1/meter_test")
    def p1_meter_test():
        data = request.get_json(silent=True) or {}
        if not data.get("realtime_mode", False):
            return fail("Realtime Mode is OFF")
        try:
            result = engine.meter_test()
        except Phase1Error as error:
            return fail(error)
        except Exception as error:
            print("Phase 1 meter test error:", repr(error))
            return fail(error, 500)
        result["ok"] = True
        return jsonify(result)

    @bp.post("/api/phase1/start")
    def p1_start():
        data = request.get_json(silent=True) or {}
        if not data.get("realtime_mode", False):
            return fail("Realtime Mode is OFF")
        try:
            result = engine.start(data)
        except Phase1Error as error:
            return fail(error)
        result["ok"] = True
        return jsonify(result)

    @bp.post("/api/phase1/stop")
    def p1_stop():
        try:
            engine.stop()
        except Exception as error:
            return fail(error, 500)
        return jsonify({"ok": True})

    @bp.get("/api/phase1/status")
    def p1_status():
        out = engine.status(request.args.get("since", 0, type=int))
        out["ok"] = True
        return jsonify(out)

    def run_folder(run_id):
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,120}", run_id or ""):
            return None
        folder = engine.base_dir / run_id
        return folder if folder.is_dir() else None

    @bp.post("/api/phase1/video/<run_id>")
    def p1_video(run_id):
        folder = run_folder(run_id)
        if folder is None:
            return fail("Unknown run.", 404)
        ext = "mp4" if request.args.get("ext") == "mp4" else "webm"
        target = folder / ("video." + ext)
        size = 0
        with target.open("wb") as handle:
            while True:
                chunk = request.stream.read(1 << 20)
                if not chunk:
                    break
                handle.write(chunk)
                size += len(chunk)
        return jsonify({"ok": True, "file": str(target), "bytes": size})

    @bp.get("/api/phase1/form")
    def p1_form_get():
        return jsonify({"ok": True, "form": load_form(engine.base_dir)})

    @bp.post("/api/phase1/form")
    def p1_form_save():
        data = request.get_json(silent=True) or {}
        return jsonify({"ok": True,
                        "form": save_form(engine.base_dir, data.get("form"))})

    @bp.post("/api/phase1/github")
    def p1_github():
        """Save one finished run to GitHub. No hardware is touched."""
        data = request.get_json(silent=True) or {}
        folder = run_folder(str(data.get("run_id", "")))
        if folder is None:
            return fail("Unknown run.", 404)
        run = engine.run
        if run and run["running"] and run["run_id"] == folder.name:
            return fail("This run is still going. Save it after it ends.")
        try:
            result = git_save_run(folder)
        except Phase1Error as error:
            return fail(error)
        result["ok"] = True
        return jsonify(result)

    @bp.post("/api/phase1/github_code")
    def p1_github_code():
        """Save the panel's program files to GitHub. No hardware is touched."""
        try:
            result = git_save_code()
        except Phase1Error as error:
            return fail(error)
        result["ok"] = True
        return jsonify(result)

    @bp.post("/api/phase1/truth")
    def p1_truth():
        """What a person saw: did the droplet really arrive on this row?"""
        data = request.get_json(silent=True) or {}
        folder = run_folder(str(data.get("run_id", "")))
        if folder is None:
            return fail("Unknown run.", 404)
        truth = str(data.get("truth", ""))
        if truth not in ("arrived", "not_arrived"):
            return fail("truth must be arrived or not_arrived.")
        try:
            row = int(data.get("row"))
        except (TypeError, ValueError):
            return fail("row must be a number.")
        _append_csv(folder / "truth.csv", ["row", "truth", "labelled"],
                    [{"row": row, "truth": truth, "labelled": _now_iso()}])
        return jsonify({"ok": True})

    return bp
