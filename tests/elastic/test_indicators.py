"""Offline checks for repeatable Elastic indicator imports and expiry."""
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))
import build_elastic as elastic  # noqa: E402


def row(value, kind="ipv4", review="2027-04-01", confidence="medium"):
    return dict(value=value, type=kind, review_by=review, confidence=confidence,
                context="fixture", actor="", source="test", source_url="https://example.invalid",
                reported="2026-10-01", framework="artex")


def snapshot(*rows):
    with (patch.object(elastic.build_feeds, "load", return_value=rows),
          patch.object(elastic.build_feeds, "ACTIVE_AS_OF", "2026-12-19")):
        index, bulk, template = elastic.build_indicators()
    lines = [json.loads(line) for line in bulk.splitlines()]
    return index, [(a["index"], b) for a, b in zip(lines[::2], lines[1::2], strict=True)], json.loads(template)


class IndicatorSnapshots(unittest.TestCase):
    def test_repeat_import_and_withdrawal(self):
        first = row("192.0.2.1")
        second = row("example.invalid", "domain", "")
        initial, pairs, template = snapshot(first, second)
        self.assertEqual((initial, pairs, template), snapshot(second, first))
        stored = {}
        for action, doc in pairs * 2:
            self.assertEqual(action["_index"], initial)
            stored[action["_id"]] = doc
        self.assertEqual(len(stored), 2)
        updated, remaining, _ = snapshot(first)
        self.assertNotEqual(initial, updated)
        self.assertEqual(elastic.indicator_rule(updated)["threat_index"], [updated])
        self.assertEqual(len(remaining), 1)
        self.assertEqual(stored[remaining[0][0]["_id"]], remaining[0][1])
        self.assertEqual(updated, snapshot(first, dict(second, confidence="low"))[0])
        self.assertNotEqual(updated, snapshot(dict(first, context="revised"))[0])

    def test_expiry_covers_the_review_day_and_does_not_depend_on_reimport(self):
        _, pairs, _ = snapshot(row("192.0.2.1", review="2026-01-01"), row("192.0.2.2"),
                               row("2001:db8::1", "ipv6", ""), row("example.invalid", "domain"))
        self.assertEqual(len(pairs), 3)
        until = "threat.indicator.valid_until"
        self.assertEqual([doc[until] for _, doc in pairs if until in doc], ["2027-04-02T00:00:00Z"])
        self.assertEqual(elastic.indicator_rule("test")["threat_query"], f"not {until}:* or {until} > now")

    def test_exact_addresses_and_mapping(self):
        index, pairs, template = snapshot(row("192.0.2.0/30"))
        self.assertTrue(index.startswith(elastic.IOC_PREFIX))
        props = template["template"]["mappings"]["properties"]
        self.assertEqual(props["threat.indicator.ip"]["type"], "ip")
        self.assertEqual(props["threat.indicator.valid_until"]["type"], "date")
        self.assertEqual([d["threat.indicator.ip"] for _, d in pairs], [f"192.0.2.{n}" for n in range(4)])
        with self.assertRaisesRegex(ValueError, "too large"):
            snapshot(row("2001:db8::/64", "ipv6"))
        with self.assertRaisesRegex(ValueError, "overlapping"):
            snapshot(row("192.0.2.0/30"), row("192.0.2.2"))
