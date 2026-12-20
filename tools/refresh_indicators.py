#!/usr/bin/env python3
"""Advance the shared IP review date and rebuild the affected artifacts, or check release freshness."""
import argparse
import csv
import datetime as dt
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CUTOFF = ROOT / "iocs" / "as-of.txt"
BUILDERS = ("build_feeds", "build_waf", "build_elastic", "build_sentinel", "build_splunk", "build_attack", "build_dashboard")


def check_freshness(rows, snapshot, target):
    """An older snapshot is usable until the first included IP leaves its review window."""
    if target < snapshot:
        raise ValueError(f"cannot move the snapshot backwards from {snapshot} to {target}")
    expired = sum(1 for r in rows if r["type"] in ("ipv4", "ipv6") and r["review_by"]
                  and snapshot <= dt.date.fromisoformat(r["review_by"]) < target)
    if expired:
        raise ValueError(f"{expired} IP rows have expired since {snapshot}. Run python tools/refresh_indicators.py")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--as-of", type=dt.date.fromisoformat, default=dt.datetime.now(dt.timezone.utc).date(),
                        help="YYYY-MM-DD, defaults to today in UTC")
    parser.add_argument("--check", action="store_true", help="check expiry without writing any files")
    args = parser.parse_args()
    snapshot = dt.date.fromisoformat(CUTOFF.read_text().strip())
    if args.as_of < snapshot:
        parser.error(f"snapshot is already at {snapshot}")
    if args.check:
        with (ROOT / "iocs" / "indicators.csv").open(encoding="utf-8", newline="") as source:
            try:
                check_freshness(csv.DictReader(source), snapshot, args.as_of)
            except ValueError as exc:
                parser.error(str(exc))
        print(f"No IPs expired between {snapshot} and {args.as_of}")
        return

    CUTOFF.write_text(f"{args.as_of}\n", encoding="ascii")
    for builder in BUILDERS:
        subprocess.run([sys.executable, str(ROOT / "tools" / f"{builder}.py")], cwd=ROOT, check=True)


if __name__ == "__main__":
    main()
