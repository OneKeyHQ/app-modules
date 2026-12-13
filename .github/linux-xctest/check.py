from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

component = sys.argv[1]
root = Path.home()
files = root / "src/native-views" / f"react-native-{component}" / "ios/tests"
pattern = re.compile(r"^\s*(?:func\s+|-\s*\(void\)\s*)(test\w+)\s*(?:\(|$|\{)", re.M)
expected = set()
for path in files.iterdir():
    if path.suffix not in (".mm", ".swift"):
        continue
    suite = None
    for line in path.read_text().splitlines():
        declaration = re.search(r"(?:class|extension|@implementation)\s+(\w+Tests)\b", line)
        if declaration:
            suite = declaration[1]
        method = pattern.match(line)
        if method:
            if not suite:
                sys.exit(f"Missing XCTestCase for {method[1]}")
            expected.add((suite, method[1]))
cases = ET.parse(root / f"{component}.xml").findall(".//testcase")
bad = [c for c in cases if any(c.find(tag) is not None for tag in ("failure", "error", "skipped"))]
missing = [(suite, method) for suite, method in expected if not any(
    suite in (c.get("classname", "") + c.get("name", "")) and
    re.search(r"\b" + method + r"\b", c.get("name", "")) for c in cases)]
print(f"{component} expected={len(expected)} executed={len(cases)} failed_or_skipped={len(bad)} missing={missing}")
if not expected or missing or bad or len(cases) != len(expected):
    sys.exit(1)
