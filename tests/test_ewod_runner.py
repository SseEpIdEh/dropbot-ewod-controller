"""Simulation tests for ewod_runner.py.

These use a fake DropBot, so they check timing, arrival rules, Stop and
logging logic only. They say nothing about the real hardware.

Run from the project folder:

    python -m pytest tests/test_ewod_runner.py -q
"""

import csv
import random
import sys
import threading
import time
from pathlib import Path

import pytest
from flask import Flask

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import ewod_runner  # noqa: E402


class FakeProxy:
    """A droplet reaches the driven electrode `travel_s` after switch-on."""

    number_of_channels = 120

    def __init__(self, travel_s=0.30, empty_pf=1.0, covered_pf=5.0,
                 droplet=True, read_s=0.003):
        self.travel_s = travel_s
        self.empty_pf = empty_pf
        self.covered_pf = covered_pf
        self.droplet = droplet
        self.read_s = read_s
        self.voltage = 0.0
        self.frequency = 0.0
        self.states = [0] * self.number_of_channels
        self.t_on = None
        self.parked = False      # droplet already sits on the electrode
        self.rng = random.Random(1)

    def set_disabled_channels_mask(self, mask):
        self.mask = list(mask)

    def set_state_of_channels(self, states, append=False, verify=True):
        self.states = list(states)
        self.t_on = time.monotonic() if any(states) else None

    def turn_off_all_channels(self):
        self.states = [0] * self.number_of_channels
        self.t_on = None

    def capacitance(self, n_samples):
        """Firmware routine on the real DropBot."""
        return self._read()

    def _read(self):
        time.sleep(self.read_s)
        noise = self.rng.gauss(0, 0.01)
        if self.t_on is None:
            return 0.0
        if not self.droplet:
            return (self.empty_pf + noise) * 1e-12
        if self.parked:
            return (self.covered_pf + noise) * 1e-12
        progress = min(1.0, (time.monotonic() - self.t_on) / self.travel_s)
        value = self.empty_pf + progress * (self.covered_pf - self.empty_pf)
        return (value + noise) * 1e-12


@pytest.fixture()
def rig(tmp_path, monkeypatch):
    monkeypatch.setattr(ewod_runner, "RUNS_DIR", tmp_path / "runs")
    monkeypatch.setattr(ewod_runner, "CAL_FILE", tmp_path / "cal.json")
    ewod_runner.stop_event.clear()
    ewod_runner._stopped_runs.clear()
    ewod_runner.cancel_watchdog()
    proxy = FakeProxy()
    app = Flask(__name__)
    app.register_blueprint(ewod_runner.create_runner(lambda: proxy))
    client = app.test_client()
    yield proxy, client, tmp_path
    ewod_runner.cancel_watchdog()


def step(client, **kwargs):
    body = {"channels": [32], "voltage": 100, "frequency": 10000,
            "duration": 1.0, "realtime_mode": True}
    body.update(kwargs)
    return client.post("/api/dropbot/step", json=body)


def calibrate(proxy, client):
    proxy.droplet = False
    assert client.post("/api/dropbot/calibrate", json={
        "channels": [32], "state": "empty", "realtime_mode": True,
    }).get_json()["ok"]
    proxy.droplet = True
    proxy.parked = True
    result = client.post("/api/dropbot/calibrate", json={
        "channels": [32], "state": "covered", "realtime_mode": True,
    }).get_json()
    proxy.parked = False
    return result


def test_fixed_step_holds_the_full_duration(rig):
    proxy, client, _ = rig
    result = step(client, done_rule="fixed", duration=0.5).get_json()
    assert result["ok"] and result["end_reason"] == "fixed_done"
    assert abs(result["actual_duration_s"] - 0.5) < 0.015
    assert not result["arrived"]
    assert proxy.states[32] == 1          # held for the next step


def test_calibration_reports_step_and_noise(rig):
    proxy, client, _ = rig
    result = calibrate(proxy, client)
    assert result["ok"]
    assert abs(result["step_pf"] - 4.0) < 0.1
    assert result["step_over_noise"] > 50
    assert not any(proxy.states)          # calibration ends with all off


def test_level_rule_ends_on_arrival(rig):
    proxy, client, _ = rig
    calibrate(proxy, client)
    result = step(client, done_rule="level", duration=3.0,
                  arrival_fraction=0.8).get_json()
    assert result["arrived"] and result["end_reason"] == "arrived"
    # 80% of the travel is 0.24 s; three readings confirm it.
    assert 0.24 <= result["arrival_time_s"] <= 0.40
    assert result["actual_duration_s"] < 0.6


def test_level_rule_reports_a_droplet_that_never_arrives(rig):
    proxy, client, _ = rig
    calibrate(proxy, client)
    proxy.droplet = False
    result = step(client, done_rule="level", duration=0.4).get_json()
    assert not result["arrived"] and result["end_reason"] == "max_time"
    assert abs(result["actual_duration_s"] - 0.4) < 0.02


def test_level_without_calibration_falls_back_to_plateau(rig):
    _, client, _ = rig
    result = step(client, done_rule="level", duration=3.0).get_json()
    assert result["done_rule_used"] == "plateau"
    assert result["note"]
    assert result["arrived"]
    assert 0.30 <= result["arrival_time_s"] <= 0.60


def test_plateau_rule_does_not_fire_without_a_rise(rig):
    proxy, client, _ = rig
    proxy.droplet = False
    result = step(client, done_rule="plateau", duration=0.4).get_json()
    assert not result["arrived"]


def test_stop_ends_a_step_and_switches_everything_off(rig):
    proxy, client, _ = rig
    box = {}

    def run():
        box["result"] = step(client, done_rule="fixed",
                             duration=3.0).get_json()

    worker = threading.Thread(target=run)
    worker.start()
    time.sleep(0.2)
    assert client.post("/api/dropbot/stop", json={}).get_json()["ok"]
    worker.join(timeout=2)
    assert box["result"]["end_reason"] == "stopped"
    assert box["result"]["actual_duration_s"] < 0.35
    assert not any(proxy.states)


def test_second_step_is_refused_while_one_runs(rig):
    _, client, _ = rig
    worker = threading.Thread(
        target=lambda: step(client, done_rule="fixed", duration=0.4))
    worker.start()
    time.sleep(0.1)
    assert step(client).status_code == 409
    worker.join(timeout=2)


def test_stopped_run_refuses_late_steps(rig):
    _, client, _ = rig
    run_id = client.post("/api/run/start", json={}).get_json()["run_id"]
    client.post("/api/dropbot/stop", json={"run_id": run_id})
    assert step(client, run_id=run_id).status_code == 409


def test_realtime_mode_off_is_refused(rig):
    _, client, _ = rig
    assert step(client, realtime_mode=False).status_code == 400


def test_run_log_has_one_line_per_step_and_every_reading(rig):
    _, client, tmp_path = rig
    run_id = client.post("/api/run/start", json={
        "protocol": [{"duration": 0.2}], "meta": {"gap_mm": 0.2},
    }).get_json()["run_id"]
    step(client, run_id=run_id, step_index=0, duration=0.2)
    step(client, run_id=run_id, step_index=1, duration=0.2)
    client.post("/api/run/end", json={"run_id": run_id})
    folder = tmp_path / "runs" / run_id
    with (folder / "steps.csv").open() as handle:
        steps = list(csv.DictReader(handle))
    with (folder / "readings.csv").open() as handle:
        readings = list(csv.DictReader(handle))
    assert [row["step_index"] for row in steps] == ["0", "1"]
    assert len(readings) > 10
    assert (folder / "meta.json").exists()
    assert (folder / "end.json").exists()


def test_watchdog_switches_off_when_no_command_follows(rig, monkeypatch):
    proxy, client, _ = rig
    monkeypatch.setattr(ewod_runner, "WATCHDOG_S", 0.2)
    step(client, done_rule="fixed", duration=0.1)
    assert proxy.states[32] == 1
    time.sleep(0.4)
    assert not any(proxy.states)


class LibraryOnlyProxy(FakeProxy):
    """No firmware routine, and the library's default method is broken,
    as it is with newer pandas/numpy on the real setup."""

    capacitance = None

    def measure_capacitance(self, n_samples=50, amplitude="filtered_mean"):
        if amplitude == "filtered_mean":
            raise IndexError("invalid index to scalar variable.")
        return self._read()


def test_reading_falls_back_when_the_first_method_fails(tmp_path, monkeypatch):
    monkeypatch.setattr(ewod_runner, "RUNS_DIR", tmp_path / "runs")
    monkeypatch.setattr(ewod_runner, "CAL_FILE", tmp_path / "cal.json")
    ewod_runner.stop_event.clear()
    proxy = LibraryOnlyProxy()
    app = Flask(__name__)
    app.register_blueprint(ewod_runner.create_runner(lambda: proxy))
    result = step(app.test_client(), done_rule="fixed",
                  duration=0.2).get_json()
    ewod_runner.cancel_watchdog()
    assert result["ok"] and result["n_readings"] > 3
    assert result["capacitance_method"] == "library_percentile"
