#!/usr/bin/env python3
"""Build a portable Korean dashboard from shipped SIEM rules and the IP review schedule."""
import argparse
import configparser
import csv
import datetime as dt
import ipaddress
import json
import re
from pathlib import Path

import build_splunk

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "tools/dashboard"
OUT = ROOT / "deploy/dashboard/index.html"


def splunk_kind(title):
    if title.startswith("Indicators - ") or title.endswith("Indicator sweep"):
        return "indicators"
    if title.startswith("ARTEX - User agent"):
        return "web"
    if title == build_splunk.CHAIN_NAME:
        return "correlations"
    return "cloud" if title.startswith("ARTEX - ") else "other"


def catalog():
    names = {slug: details[0] for slug, details in build_splunk.FRAMEWORKS.items()}
    names.update(behaviors="공통 행위", general="일반 침해", indicators="공통 IOC")
    conf = configparser.RawConfigParser(interpolation=None)
    saved = build_splunk.OUT / build_splunk.APP / "default/savedsearches.conf"
    conf.read_string(saved.read_text(encoding="utf-8").replace("\\\n", " "))
    splunk = {}
    for title in conf.sections():
        match = re.search(r'aad_framework="([^"]+)"', conf[title]["search"])
        sigma = re.search(r"Sigma rule [^,]+/sigma/([^/]+)/[^,]+, id ([0-9a-f-]{36})\.$",
                          conf[title]["description"])
        kind, rule_id = sigma.groups() if sigma else (splunk_kind(title), "")
        splunk[title] = [match[1] if match else "indicators", conf[title]["action.notable.param.severity"],
                         rule_id, kind]
    elastic = {}
    path = ROOT / "generated/elastic_ndjson/agentic-attack-detections.ndjson"
    for line in path.read_text(encoding="utf-8").splitlines():
        rule = json.loads(line)
        match = re.search(r"/main/(?:frameworks/)?([^/]+)/", rule["note"])
        group = "indicators" if rule["type"] == "threat_match" else match[1]
        category = re.search(r"/sigma/([^/]+)/", rule["note"])
        if category:
            kind = category[1]
        elif rule["type"] == "threat_match":
            kind = "indicators"
        elif "three_attack_tactics" in rule["note"]:
            kind = "correlations"
        else:
            kind = "cloud" if "aws_dryrun" in rule["note"] else "other"
        elastic[rule["rule_id"]] = [group, rule["severity"], rule["name"], kind]
    ips = []
    with (ROOT / "iocs/indicators.csv").open(newline="", encoding="utf-8") as source:
        for row in csv.DictReader(source):
            if row["type"] not in ("ipv4", "ipv6"):
                continue
            ipaddress.ip_network(row["value"], strict=False)
            if row["review_by"]:
                dt.date.fromisoformat(row["review_by"])
            ips.append([row[k] for k in ("value", "framework", "confidence", "review_by")])
    return dict(names=names, splunk=splunk, elastic=elastic, ips=ips,
                date=(ROOT / "iocs/as-of.txt").read_text().strip())


def build():
    data = json.dumps(catalog(), ensure_ascii=False, sort_keys=True, separators=(",", ":")).replace("<", "\\u003c")
    page = (SRC / "index.html").read_text(encoding="utf-8")
    for name in ("style.css", "monthly.css", "data.js", "triage.js", "journal.js", "quality.js", "revisions.js",
                 "daily.js", "monthly.js", "improvements.js", "improvement-ui.js",
                 "monthly-ui.js", "revision-ui.js", "app.js"):
        page = page.replace("{{" + name + "}}", (SRC / name).read_text(encoding="utf-8"))
    return page.replace("{{catalog}}", data).encode()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    output = build()
    if args.check:
        if not OUT.exists() or OUT.read_bytes() != output:
            parser.error("stale dashboard, run python tools/build_dashboard.py")
    else:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_bytes(output)
    print(f"{OUT.relative_to(ROOT)} ({len(output):,} bytes)")
