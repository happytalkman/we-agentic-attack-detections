# Elastic Security import

`tools/build_elastic.py` generates the files below from the Sigma rules, the ARTEX rules in `frameworks/artex/elastic/rules/` and `iocs/indicators.csv`. Use files from the same build.

| File | Contents |
|---|---|
| `agentic-attack-detections.ndjson` | Disabled Sigma query rules, ES\|QL correlations, hand-written ARTEX rules and an indicator match rule |
| `agentic-attack-indicators-template.json` | Elasticsearch index template for IP, keyword and date fields |
| `agentic-attack-indicators.ndjson` | Medium and high confidence indicators with bulk actions that name the snapshot index and document ID |

## Load or refresh indicators

Skip this section if you leave the indicator match rule disabled. Set `ES` and `KIBANA` to your Elasticsearch and Kibana URLs. Run these examples in Bash with curl and jq from the directory containing the three files. The examples prompt for the elastic user's password. The installer needs permission to manage index templates and create and write `aad-indicators-*` indices. The rule's execution user needs read access to the snapshot.

1. Apply the template **before** the first write to a new snapshot. Use the same template name for upgrades.

   ```bash
   set -eo pipefail
   curl -fsS -u elastic -X PUT -H 'Content-Type: application/json' \
     --data-binary @agentic-attack-indicators-template.json \
     "$ES/_index_template/aad-indicators" | jq -e '.acknowledged == true'
   ```

2. Confirm the target matches the rule and load the snapshot. The bulk file specifies its own index. An HTTP success can still contain individual write failures.

   ```bash
   index=$(jq -r 'select(.type=="threat_match") | .threat_index[0]' agentic-attack-detections.ndjson)
   [[ "$index" =~ ^aad-indicators-[0-9a-f]{24}$ ]]
   jq -es --arg index "$index" 'length > 0 and length % 2 == 0 and
     all(.[range(0;length;2)]; .index._index == $index)' agentic-attack-indicators.ndjson
   curl -fsS -u elastic -H 'Content-Type: application/x-ndjson' \
     --data-binary @agentic-attack-indicators.ndjson "$ES/_bulk?refresh=wait_for" |
     jq -e 'if .errors == false then true else [.items[].index.error | select(.)] | error end'
   ```

   If a write fails, fix it and repeat the load before importing the new rules. Replaying a snapshot replaces the same IDs. Changes to the indicators or mapping produce a different index. The previous rule keeps reading the previous snapshot until you import the new rule.

## Import rules

Use Security > Rules > Import and select `agentic-attack-detections.ndjson`. To replace existing rules with the same IDs, use the overwrite option or run the following command. Save local customizations first.

```bash
curl -fsS -u elastic -H 'kbn-xsrf: true' -F file=@agentic-attack-detections.ndjson \
  "$KIBANA/api/detection_engine/rules/_import?overwrite=true" | jq -e '.success == true'
```

Review the event index patterns (`logs-*`, `filebeat-*`, `winlogbeat-*`, `packetbeat-*`) and enable the rules you use. The ES|QL correlations require the corresponding AWS and Azure integration fields.

The match rule reads exactly one snapshot. Addresses are eligible through their UTC review day and expire at the next midnight even without a new import. CIDRs up to 256 addresses expand into individual IPs. Domain matching is exact. The Splunk app and Sentinel watchlist also match subdomains.

**Migration and retention.** The new rule does not read the previous `logs-ti_agentic_attacks-default` data stream. Other consumers of `logs-ti_*` need an explicit snapshot index to see the new feed. Keep the previous snapshot and rules for rollback. Retire unreferenced indices according to your retention policy. Importing a release never deletes previous indices or streams.
