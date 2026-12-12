"""Restore refs by OSM way ID from the same pinned extract as the prepared ways."""
import argparse
import json
import re
from pathlib import Path

import osmium


# Copies each way's `ref` (route number, used for shields and directions) from
# the same pinned OSM extract back onto the prepared ways, matched by way ID.
# Every prepared way must exist in the extract. Refs absent from the extract
# are removed from the prepared data. The output file must not already exist.
def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("extract", type=Path)
    parser.add_argument("prepared_ways", type=Path)
    parser.add_argument("output_ways", type=Path)
    args = parser.parse_args()

    prepared = json.loads(args.prepared_ways.read_text(encoding="utf-8"))
    tags_by_id = {}
    for feature in prepared["features"]:
        match = re.fullmatch(r"(?:osm-w)?(\d+)", str(feature["id"]))
        if not match or int(match[1]) in tags_by_id:
            parser.error("Expected unique OSM way IDs (integer or osm-w<ID>)")
        properties = feature["properties"]
        # Tags may sit under properties.tags or directly in properties; the dict is
        # shared with `prepared`, so writing a ref below updates the output data.
        tags_by_id[int(match[1])] = properties.get("tags", properties)

    matched = set()
    refs = {}
    for way in osmium.FileProcessor(args.extract, osmium.osm.WAY):
        if way.id in tags_by_id:
            matched.add(way.id)
            ref = (way.tags.get("ref") or "").strip()
            if ref:
                refs[way.id] = ref

    if matched != tags_by_id.keys():
        parser.error(f"{len(tags_by_id.keys() - matched)} prepared ways are missing from the pinned extract")
    removed = 0
    for way_id, tags in tags_by_id.items():
        if way_id in refs:
            tags["ref"] = refs[way_id]
        elif "ref" in tags:
            del tags["ref"]
            removed += 1

    with args.output_ways.open("x", encoding="utf-8") as output:
        json.dump(prepared, output, ensure_ascii=False, separators=(",", ":"))
        output.write("\n")
    print(f"Matched {len(matched)} prepared ways. {len(refs)} have a ref in the extract.")
    print(f"Removed {removed} prepared refs absent from the extract.")


if __name__ == "__main__":
    main()
