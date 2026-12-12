"""Tests for phase1.py with a fake DropBot and a fake camera.

They check the decision logic, the recovery order, Stop and the log files.
They say nothing about the real chip.

Run from the project folder:

    python -m unittest tests.test_phase1
"""

import csv
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import ewod_runner  # noqa: E402
import phase1  # noqa: E402

EMPTY_PF, FULL_PF = 1.0, 5.0
EMPTY_COV, FULL_COV = 0.02, 0.60


class FakeRig:
    """One droplet.  It follows the single electrode that is on, after
    `travel_s`, unless that electrode is dead or still sticky."""

    number_of_channels = 120

    def __init__(self, start, travel_s=0.05):
        self.pos = start
        self.travel_s = travel_s
        self.dead = set()           # the droplet never gets there
        self.sticky = {}            # channel -> switch-ons still needed
        self.ghost = set()          # camera shows liquid there, wrongly
        self.on = []
        self.t_on = None
        self.voltage = self.frequency = 0.0
        self.max_on = 0

    # -- DropBot calls used by the app ------------------------------------
    def set_disabled_channels_mask(self, mask):
        pass

    def set_state_of_channels(self, states, append=False, verify=True):
        on = [i for i, s in enumerate(states) if s]
        self.max_on = max(self.max_on, len(on))
        if on != self.on:
            for c in on:
                if c in self.sticky:
                    self.sticky[c] -= 1
            self.on, self.t_on = on, time.monotonic()

    def turn_off_all_channels(self):
        self.on, self.t_on = [], None

    def capacitance(self, n_samples):
        time.sleep(0.002)
        self._physics()
        if not self.on:
            return 0.0
        return (FULL_PF if self.pos in self.on else EMPTY_PF) * 1e-12

    # -- simulation ----------------------------------------------------------
    def _physics(self):
        if len(self.on) != 1 or self.t_on is None:
            return
        c = self.on[0]
        if c == self.pos or c in self.dead or self.sticky.get(c, 0) > 0:
            return
        if time.monotonic() - self.t_on >= self.travel_s:
            self.pos = c

    def coverage(self):
        self._physics()
        cov = {c: EMPTY_COV for c in range(20)}
        cov[self.pos] = FULL_COV
        for c in self.ghost:
            cov[c] = FULL_COV
        return cov


def write_cal(channels=(1,)):
    cal = {}
    for c in channels:
        cal[str(c)] = {
            "empty": {"cap_pf_mean": EMPTY_PF, "cap_pf_std": 0.01,
                      "vision_mean": EMPTY_COV, "vision_std": 0.01},
            "full": {"cap_pf_mean": FULL_PF, "cap_pf_std": 0.01,
                     "vision_mean": FULL_COV, "vision_std": 0.01},
        }
    phase1.save_cal(cal)


FAST = {"min_time": 0.0, "max_time": 0.4, "period": 0.02, "recheck_s": 0.2,
        "recovery_watch_s": 0.3, "pulse_ms": 5, "pulse_count": 3,
        "rock_s": 0.05, "settle_s": 0.0}

# 0 - 1 - 2 - 3 in a row, with a side way 1 - 5 - 3 around electrode 2.
GRAPH = {0: {1}, 1: {0, 2, 5}, 2: {1, 3}, 3: {2, 5}, 5: {1, 3}}


class Phase1Test(unittest.TestCase):

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        phase1.CAL_FILE = root / "calibration.json"
        ewod_runner._cap_method.update(name=None, proxy_id=None)
        ewod_runner.stop_event.clear()
        self.rig = FakeRig(start=0)
        self.engine = phase1.Phase1Engine(lambda: self.rig, neighbours=GRAPH,
                                          base_dir=root / "runs")
        write_cal()
        self._feeding = True
        feeder = threading.Thread(target=self._feed, daemon=True)
        feeder.start()
        self.addCleanup(self._stop_feed, feeder)
        time.sleep(0.05)

    def _feed(self):
        while self._feeding:
            self.engine.vision.push(self.rig.coverage())
            time.sleep(0.02)

    def _stop_feed(self, feeder):
        self._feeding = False
        feeder.join(1)

    def go(self, controller, path, **extra):
        request = dict(FAST, controller=controller, path=path, **extra)
        started = self.engine.start(request)
        self.engine.join(20)
        self.assertFalse(self.engine.is_running())
        self.assertEqual(self.rig.on, [], "electrodes must end OFF")
        self.assertFalse(ewod_runner.step_busy.locked())
        folder = Path(started["folder"])
        end = json.loads((folder / "end.json").read_text())
        return self.engine.run["rows"], end, folder

    # ------------------------------------------------------------------
    def test_every_controller_completes_a_clean_path(self):
        for controller in phase1.CONTROLLERS:
            self.rig.pos = 0
            rows, end, folder = self.go(controller, [0, 1, 2, 3])
            self.assertEqual(end["result"], "completed", controller)
            self.assertEqual([r["state"] for r in rows], ["Confirmed"] * 3)
            self.assertEqual(self.rig.pos, 3)
            for name in ("meta.json", "table.csv", "samples.csv",
                         "commands.csv"):
                self.assertTrue((folder / name).exists(), name)
        self.assertEqual(self.rig.max_on, 1, "only one electrode at a time")

    def test_laps_go_forth_and_back(self):
        rows, end, _ = self.go("gated", [0, 1, 2], laps=2)
        self.assertEqual([r["target"] for r in rows], [1, 2, 1, 0])
        self.assertEqual(end["hops_confirmed"], 4)

    def test_sticky_electrode_is_freed_by_fast_switch(self):
        self.rig.sticky[2] = 3      # needs three more switch-ons
        rows, end, _ = self.go("gated", [0, 1, 2])
        self.assertEqual(end["result"], "completed")
        self.assertEqual([(r["state"], r["recovery_step"]) for r in rows], [
            ("Confirmed", ""), ("Failed", ""), ("Confirmed", "fast_switch")])
        self.assertEqual(end["recovery"]["fast_switch"],
                         {"tried": 1, "worked": 1})

    def test_or_fusion_advances_on_a_wrong_camera_yes(self):
        self.rig.dead.add(2)
        self.rig.ghost.add(2)       # camera says "there", capacitance "no"
        rows, end, _ = self.go("fusion_or", [0, 1, 2, 3])
        self.assertEqual(rows[1]["state"], "Confirmed")     # a false advance
        self.assertIs(rows[1]["cap_yes"], False)
        self.assertNotEqual(self.rig.pos, 2)

    def test_gated_freezes_on_disagreement_then_reroutes(self):
        self.rig.dead.add(2)
        self.rig.ghost.add(2)
        rows, end, _ = self.go("gated", [0, 1, 2, 3])
        steps = [(r["state"], r["recovery_step"]) for r in rows]
        self.assertEqual(steps[:6], [
            ("Confirmed", ""), ("Uncertain", ""), ("Uncertain", "recheck"),
            ("Uncertain", "fast_switch"), ("Uncertain", "back_and_forth"),
            ("Uncertain", "reroute")])
        self.assertEqual(end["result"], "completed")
        self.assertEqual(end["reroutes"], 1)
        self.assertEqual(self.rig.pos, 3)
        self.assertEqual([r["target"] for r in rows[-2:]], [5, 3])

    def test_no_other_path_is_flagged_and_stops(self):
        self.rig.dead.add(2)
        rows, end, _ = self.go("gated", [0, 1, 2])     # 2 is the last stop
        self.assertEqual(end["result"], "flagged")
        self.assertEqual(rows[-1]["state"], "Flagged")
        self.assertEqual([r["recovery_step"] for r in rows[1:]],
                         ["", "fast_switch", "back_and_forth", "flag"])

    def test_stop_ends_the_run_and_switches_off(self):
        self.rig.dead.add(1)
        request = dict(FAST, controller="gated", path=[0, 1], max_time=10)
        self.engine.start(request)
        time.sleep(0.15)
        self.engine.stop()
        self.engine.join(5)
        self.assertEqual(self.engine.run["result"], "stopped")
        self.assertEqual(self.rig.on, [])

    def test_start_is_refused_without_calibration_or_camera(self):
        phase1.save_cal({})
        with self.assertRaises(phase1.Phase1Error):
            self.engine.start(dict(FAST, controller="gated", path=[0, 1]))
        write_cal()
        self._feeding = False
        time.sleep(phase1.VISION_STALE_S + 0.2)
        with self.assertRaises(phase1.Phase1Error):
            self.engine.start(dict(FAST, controller="vision", path=[0, 1]))
        rows, end, _ = self.go("capacitance", [0, 1])   # needs no camera
        self.assertEqual(end["result"], "completed")
        self.assertIsNone(rows[0]["vision_yes"])

    def test_voltage_above_the_limit_is_refused(self):
        with self.assertRaises(phase1.Phase1Error):
            self.engine.start(dict(FAST, controller="gated", path=[0, 1],
                                   voltage=200))

    def test_calibration_records_both_sensors(self):
        phase1.save_cal({})
        self.rig.pos = 9
        self.rig.dead.add(4)        # droplet far away: it does not come
        self.engine.calibrate(4, "empty", 140, 10000, n=8)
        self.rig.dead.clear()
        self.rig.pos = 4
        result = self.engine.calibrate(4, "full", 140, 10000, n=8)
        self.assertEqual(self.rig.on, [])
        entry = phase1.load_cal()["4"]
        self.assertAlmostEqual(entry["empty"]["cap_pf_mean"], EMPTY_PF, 2)
        self.assertAlmostEqual(entry["full"]["cap_pf_mean"], FULL_PF, 2)
        self.assertAlmostEqual(entry["full"]["vision_mean"], FULL_COV, 2)
        self.assertAlmostEqual(result["summary"]["cap_step"], 4.0, 1)

    def test_meter_test_reads_the_built_in_capacitors(self):
        rig = self.rig
        rig.test_pf = 0.0

        def select(index):
            rig.test_pf = {-1: 0.0, 0: 9.0, 1: 100.2, 2: 446.3}[index]
        rig.select_on_board_test_capacitor = select
        rig.capacitance = lambda n: (0.6 + rig.test_pf) * 1e-12
        result = self.engine.meter_test(n=3)
        self.assertTrue(result["meter_ok"])
        self.assertEqual(rig.test_pf, 0.0)
        self.assertFalse(ewod_runner.step_busy.locked())
        rig.capacitance = lambda n: 0.6e-12          # meter sees nothing
        self.assertFalse(self.engine.meter_test(n=3)["meter_ok"])

    def test_table_file_matches_the_live_rows(self):
        rows, _, folder = self.go("gated", [0, 1, 2])
        with (folder / "table.csv").open() as handle:
            saved = list(csv.DictReader(handle))
        self.assertEqual(len(saved), len(rows))
        self.assertEqual(saved[0]["state"], "Confirmed")

    def test_label_and_conditions_are_saved_with_the_run(self):
        _, _, folder = self.go("gated", [0, 1, 2], label="Mylar 6 / gap 0.2",
                               conditions={"gap_mm": 0.2, "film": "Mylar 6 um",
                                           "minutes_since_assembly": 4.5})
        self.assertIn("_Mylar-6-gap-0-2_gated_", folder.name)
        meta = json.loads((folder / "meta.json").read_text())
        self.assertEqual(meta["label"], "Mylar-6-gap-0-2")
        self.assertEqual(meta["conditions"]["gap_mm"], 0.2)
        self.assertEqual(meta["conditions"]["film"], "Mylar 6 um")

    def test_panel_boxes_are_remembered(self):
        base = Path(self.tmp.name) / "runs"
        phase1.save_form(base, {"p1-label": "x", "p1-record": False,
                                "not-ours": "dropped"})
        self.assertEqual(phase1.load_form(base),
                         {"p1-label": "x", "p1-record": False})

    def test_run_is_saved_to_git_and_nothing_else_is_touched(self):
        import subprocess
        root = Path(self.tmp.name)
        remote, repo = root / "remote.git", root / "repo"

        def git(*args, cwd=repo):
            return subprocess.run(("git",) + args, cwd=str(cwd), check=True,
                                  stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT).stdout.decode()

        git("init", "--bare", str(remote), cwd=root)
        git("init", str(repo), cwd=root)
        git("config", "user.email", "test@example.com")
        git("config", "user.name", "Test")
        (repo / "code.py").write_text("one\n")
        (repo / "old.txt").write_text("old\n")
        git("add", "."); git("commit", "-m", "start")
        git("remote", "add", "origin", str(remote))
        git("push", "-u", "origin", "HEAD")
        # other work in progress that must be left alone
        (repo / "code.py").write_text("two\n")
        git("rm", "--cached", "old.txt")
        run = repo / "experiments" / "phase1" / "20261211T200000_test_gated_ab12"
        run.mkdir(parents=True)
        (run / "meta.json").write_text("{}")
        (run / "table.csv").write_text("row\n1\n")

        saved_limit = phase1.GITHUB_MAX_FILE_BYTES
        self.addCleanup(setattr, phase1, "GITHUB_MAX_FILE_BYTES", saved_limit)
        (run / "video.webm").write_bytes(b"x" * 2000)
        phase1.GITHUB_MAX_FILE_BYTES = 1000
        first = phase1.git_save_run(run, repo_dir=repo)
        self.assertTrue(first["committed"] and first["pushed"], first)
        self.assertEqual(first["files"], 2)
        self.assertEqual(len(first["skipped"]), 1)
        names = git("show", "--name-only", "--format=", "HEAD").split()
        self.assertEqual(sorted(names), sorted(
            "experiments/phase1/%s/%s" % (run.name, n)
            for n in ("meta.json", "table.csv")))
        status = git("status", "--porcelain")
        self.assertIn("D  old.txt", status)        # still staged, not committed
        self.assertIn(" M code.py", status)        # still only a local edit
        self.assertIn(first["commit"], git("log", "--oneline", "-1", cwd=remote))

        again = phase1.git_save_run(run, repo_dir=repo)
        self.assertFalse(again["committed"])
        (run / "truth.csv").write_text("row,truth\n1,arrived\n")
        third = phase1.git_save_run(run, repo_dir=repo)
        self.assertTrue(third["committed"] and third["pushed"])

        # program files: only the listed ones that exist are saved
        (repo / "phase1.py").write_text("code\n")
        code = phase1.git_save_code(repo_dir=repo)
        self.assertTrue(code["committed"] and code["pushed"], code)
        self.assertEqual(code["files"], 1)
        status = git("status", "--porcelain")
        self.assertIn("D  old.txt", status)
        self.assertIn(" M code.py", status)
        self.assertFalse(phase1.git_save_code(repo_dir=repo)["committed"])


if __name__ == "__main__":
    unittest.main()
