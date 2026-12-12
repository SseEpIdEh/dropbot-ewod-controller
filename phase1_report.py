"""Summary of all Phase 1 runs:  python phase1_report.py

Reads every folder in experiments/phase1/ and prints, per controller and
case: runs, completion rate, hops advanced, false advances (from the
"Seen by you" labels), Uncertain rate, recovery success per step and the
time added by recovery.  Also writes experiments/phase1/summary.csv.
"""

import csv
import json
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "experiments" / "phase1"


def read_csv(path):
    if not path.exists():
        return []
    with path.open(newline="", encoding="utf-8") as handle:
        return list(csv.DictReader(handle))


def main():
    groups = defaultdict(lambda: defaultdict(float))
    for folder in sorted(p for p in ROOT.glob("*") if p.is_dir()):
        try:
            meta = json.loads((folder / "meta.json").read_text())
            end = json.loads((folder / "end.json").read_text())
        except (OSError, ValueError):
            continue                    # run still going, or broken folder
        if end["result"] in ("stopped", "error"):
            continue                    # a person ended it: not a result
        g = groups[(meta["controller"], meta.get("case", ""))]
        rows = read_csv(folder / "table.csv")
        truth = {r["row"]: r["truth"] for r in read_csv(folder / "truth.csv")}
        g["runs"] += 1
        g["completed"] += end["result"] == "completed"
        hops = defaultdict(list)
        for r in rows:
            hops[r["hop"]].append(r)
        for hop_rows in hops.values():
            g["hops"] += 1
            g["uncertain_hops"] += any(r["state"] == "Uncertain"
                                       for r in hop_rows)
            if len(hop_rows) > 1:       # time spent after the first check
                g["added_s"] += (float(hop_rows[-1]["t_s"])
                                 - float(hop_rows[0]["t_s"]))
        for r in rows:
            if r["state"] == "Confirmed":
                g["advances"] += 1
                label = truth.get(r["row"])
                g["labelled"] += label is not None
                g["false_advances"] += label == "not_arrived"
        for step, count in end.get("recovery", {}).items():
            g["tried_" + step] += count["tried"]
            g["worked_" + step] += count["worked"]

    steps = ["recheck", "fast_switch", "back_and_forth", "reroute"]
    header = (["controller", "case", "runs", "completion_rate", "hops",
               "advances", "labelled", "false_advances", "uncertain_rate",
               "added_s_per_hop"] + ["%s_worked/tried" % s for s in steps])
    table = []
    for (controller, case), g in sorted(groups.items()):
        table.append([
            controller, case, int(g["runs"]),
            "%.2f" % (g["completed"] / g["runs"]), int(g["hops"]),
            int(g["advances"]), int(g["labelled"]), int(g["false_advances"]),
            "%.2f" % (g["uncertain_hops"] / g["hops"]) if g["hops"] else "",
            "%.2f" % (g["added_s"] / g["hops"]) if g["hops"] else "",
        ] + ["%d/%d" % (g["worked_" + s], g["tried_" + s]) for s in steps])
    if not table:
        print("No finished Phase 1 runs in", ROOT)
        return
    with (ROOT / "summary.csv").open("w", newline="") as handle:
        csv.writer(handle).writerows([header] + table)
    for line in [header] + table:
        print("  ".join(str(c) for c in line))
    print("\nFalse advances only count rows you labelled with the ✓ / ✗ "
          "buttons ('labelled' column). Reroute 'worked' is not counted; "
          "look at completion.")


if __name__ == "__main__":
    main()
