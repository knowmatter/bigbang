"""Validate every T0 file in the repo against the schema, and run schema tests.

Usage: python scripts/validate_t0.py
Needs: pip install jsonschema pyyaml
"""
import glob, json, os, sys
import yaml
from jsonschema import Draft202012Validator

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCHEMA = os.path.join(REPO, "skills", "bigbang", "t0.schema.json")

schema = json.load(open(SCHEMA, encoding="utf-8"))
Draft202012Validator.check_schema(schema)
v = Draft202012Validator(schema)
fails = 0


def check(name, doc, expect_ok):
    global fails
    errs = sorted(v.iter_errors(doc), key=lambda e: list(e.path))
    ok = not errs
    status = "PASS" if ok == expect_ok else "FAIL"
    fails += status == "FAIL"
    detail = "" if ok else "  -> " + errs[0].message[:90]
    print(f"{status}  {name}: {'valid' if ok else 'invalid'}{detail}")


# Every T0 file in the repo
files = sorted(
    glob.glob(os.path.join(REPO, "skills", "bigbang", "T0.yaml"))
    + glob.glob(os.path.join(REPO, "skills", "bigbang", "examples", "*.yaml"))
    + glob.glob(os.path.join(REPO, "projects", "**", "T0*.yaml"), recursive=True)
)
for p in files:
    check(os.path.relpath(p, REPO).replace(os.sep, "/"), yaml.safe_load(open(p, encoding="utf-8")), True)

# T0 snippets in the README and docs/ (every ```yaml block that is a T0)
import re
for p in [os.path.join(REPO, "README.md")] + sorted(glob.glob(os.path.join(REPO, "docs", "*.md"))):
    text = open(p, encoding="utf-8").read()
    text = re.sub(r"^> ?", "", text, flags=re.M)   # blockquoted examples are checked too
    name = os.path.relpath(p, REPO).replace(os.sep, "/")
    for i, block in enumerate(re.findall(r"```yaml\n(.*?)```", text, re.S), 1):
        doc = yaml.safe_load(block)
        if isinstance(doc, dict) and doc.get("bigbang") == 1:
            check(f"{name} yaml block {i}", doc, True)

# Schema tests: documents that must be valid, and ones that must not
cases = json.load(open(os.path.join(REPO, "scripts", "t0_cases.json"), encoding="utf-8"))
for c in cases["valid"]: check(c["name"], c["t0"], True)
for c in cases["invalid"]: check(c["name"], c["t0"], False)
print("FAILURES:", fails)
sys.exit(1 if fails else 0)
