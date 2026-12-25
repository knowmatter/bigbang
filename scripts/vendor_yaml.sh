#!/usr/bin/env bash
# Rebuild skills/bigbang/scripts/vendor/yaml.mjs from universe's copy of the
# "yaml" package, so the skill's scripts need no install.
# Usage: (cd universe && npm ci) && bash scripts/vendor_yaml.sh
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo/universe"
out=../skills/bigbang/scripts/vendor/yaml.mjs
version=$(node -p 'require("yaml/package.json").version')
entry=.vendor-yaml-entry.mjs
trap 'rm -f "$entry" "$out.tmp"' EXIT
echo 'export { parse, stringify, parseDocument } from "yaml";' > "$entry"
npx esbuild "$entry" --bundle --format=esm --platform=browser --target=node18 --log-level=warning --outfile="$out.tmp"
{
  echo "// The \"yaml\" library $version (https://github.com/eemeli/yaml) bundled into one file, unchanged."
  echo "// Rebuild: scripts/vendor_yaml.sh in the bigbang repository."
  echo "/*"
  tr -d '\r' < node_modules/yaml/LICENSE
  echo "*/"
  tr -d '\r' < "$out.tmp"
} > "$out"
echo "yaml $version → skills/bigbang/scripts/vendor/yaml.mjs"
