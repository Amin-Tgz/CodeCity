"""Compare Doxygen XML and CodeCity against the labelled C++ fixture."""

import argparse
import json
import re
from pathlib import Path
from xml.etree import ElementTree as ET


FIXTURE = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "doxygen-comparison"


def workspace_file(value, root):
    if not value:
        return None
    path = Path(value.replace("\\", "/"))
    full_path = (root / path).resolve()
    if full_path.is_relative_to(root):
        return full_path.relative_to(root).as_posix()
    return None


def doxygen_edges(xml, root):
    compounds, functions = {}, {}
    includes, parents, references = [], [], []
    index = ET.parse(xml / "index.xml").getroot()
    for item in index.findall("compound"):
        ref = item.attrib["refid"]
        if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]*", ref):
            raise ValueError(f"Invalid Doxygen compound ID: {ref!r}")
        for node in ET.parse(xml / (ref + ".xml")).findall("compounddef"):
            identifier = node.attrib["id"]
            kind = node.get("kind")
            location = node.find("location")
            filename = workspace_file(location.get("file"), root) if location is not None else None
            compound = {"file": filename, "name": node.findtext("compoundname")}
            compounds[identifier] = compound
            if kind == "file":
                includes.extend((identifier, edge.get("refid")) for edge in node.findall("includes"))
            if kind in {"class", "struct"}:
                parents.extend((identifier, edge.get("refid")) for edge in node.findall("basecompoundref"))
            for member in node.findall("./sectiondef/memberdef[@kind='function']"):
                location = member.find("location")
                if location is None:
                    continue
                target = member.attrib["id"]
                body = location.get("bodyfile")
                has_body = body and int(location.get("bodystart", "-1")) > 0
                if has_body or target not in functions:
                    file = workspace_file(body if has_body else location.get("file"), root)
                    line = int(location.get("bodystart" if has_body else "line", "-1"))
                    functions[target] = {"file": file, "line": line, "name": member.findtext("name")}
                references.extend((target, edge.get("refid")) for edge in member.findall("references"))

    def endpoints(edges, lookup):
        return [(lookup[a], lookup[b]) for a, b in set(edges) if a in lookup and b in lookup]

    return {"include": endpoints(includes, compounds), "inherits": endpoints(parents, compounds),
            "function call": endpoints(references, functions)}


def compare(checks, edges):
    def matches(actual, expected):
        return all(actual.get(key) == value for key, value in expected.items())

    results = []
    for check in checks:
        kind = check["kind"]
        observed = any(matches(left, check["from"]) and matches(right, check["to"])
                       for left, right in edges[kind])
        row = {"kind": kind, "from": check["from"], "to": check["to"],
               "expected": check.get("present", True), "doxygenObserved": observed}
        if "observed" in check:
            row["codeCityObserved"] = check["observed"]
        if kind == "function call":
            row["doxygenEvidence"] = "function reference only"
        else:
            row["doxygenMatched"] = observed == row["expected"]
        results.append(row)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("xml", type=Path, help="directory containing Doxygen index.xml")
    parser.add_argument("codecity_report", type=Path, help="report from audit:project with the doxygen-comparison profile")
    parser.add_argument("--source-root", type=Path, default=FIXTURE, help="original fixture directory")
    args = parser.parse_args()
    try:
        report = json.loads(args.codecity_report.read_text(encoding="utf-8"))
        checks = report.get("checks")
        if not checks:
            raise ValueError("The CodeCity report contains no labelled checks.")
        print(json.dumps(compare(checks, doxygen_edges(args.xml, args.source_root.resolve())), indent=2))
    except (OSError, ET.ParseError, ValueError, KeyError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
