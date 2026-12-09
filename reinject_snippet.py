#!/usr/bin/env python3
"""Re-inject the Sats Family wallet snippet into every game page + hub.

Replaces the block from `<!-- SATS FAMILY WALLET v2` through
`<!-- /SATS FAMILY WALLET -->` (inclusive) with the snippet file content.
For a new page carrying `<!-- SNIPPET-PLACEHOLDER -->`, the placeholder line
is replaced with the snippet content instead.
"""
import re
import sys
from pathlib import Path

SNIPPET = Path.home() / "workspace/games/sats-family-wallet-snippet.html"
SITE = Path.home() / "workspace/sats-rush-website"
PAGES = ["index.html", "game.html", "merge-mania.html", "block-rush.html",
         "sats-crush.html", "boss-is-coming.html", "kitchen-chaos.html"]

START = "<!-- SATS FAMILY WALLET v2"
END = "<!-- /SATS FAMILY WALLET -->"
PLACEHOLDER = "<!-- SNIPPET-PLACEHOLDER -->"

def main():
    snippet = SNIPPET.read_text()
    if not snippet.rstrip().endswith(END):
        print("ERROR: snippet file does not end with the end marker")
        return 1
    for name in PAGES:
        p = SITE / name
        text = p.read_text()
        if START in text and END in text:
            pattern = re.compile(re.escape(START) + r".*?" + re.escape(END), re.S)
            new, n = pattern.subn(lambda m: snippet.rstrip("\n"), text, count=1)
            if n != 1:
                print(f"{name}: ERROR — expected 1 block, replaced {n}")
                return 1
            p.write_text(new)
            print(f"{name}: snippet block replaced")
        elif PLACEHOLDER in text:
            p.write_text(text.replace(PLACEHOLDER, snippet.rstrip("\n"), 1))
            print(f"{name}: placeholder filled with snippet")
        else:
            print(f"{name}: ERROR — no snippet block or placeholder found")
            return 1
    # verify: extract the snippet block from each page and compare byte-for-byte
    blocks = []
    for name in PAGES:
        text = (SITE / name).read_text()
        m = re.search(re.escape(START) + r".*?" + re.escape(END), text, re.S)
        if not m:
            print(f"{name}: ERROR — block missing after injection")
            return 1
        blocks.append(m.group(0))
    first = blocks[0]
    ok = all(b == first for b in blocks)
    print("byte-identical across all %d pages: %s" % (len(PAGES), ok))
    return 0 if ok else 1

if __name__ == "__main__":
    sys.exit(main())
