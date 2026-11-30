#!/usr/bin/env python3
"""Verify that a Pages artifact contains public application assets and explicitly exported books."""

import argparse
import re
from pathlib import Path

DIST = Path(__file__).resolve().parents[1] / "dist"
PUBLIC = {
    "index.html", "sw.js",
    "fonts/inter.woff2", "fonts/vazirmatn.woff2",
    "fonts/Inter-OFL.txt", "fonts/Vazirmatn-OFL.txt",
}
BUNDLED = re.compile(r"assets/[A-Za-z0-9_.-]+\.(?:css|js|svg|png|webp|woff2)")


BOOK_FILE = re.compile(
    r"books/[a-z0-9][a-z0-9-]{0,79}/[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}/"
    r"(?:manifest[.]json|sections/(?:en|fa)/[A-Za-z0-9_.-]+[.]html|"
    r"assets/[A-Za-z0-9_.-]+[.](?:avif|gif|jpe?g|png|svg|webp))"
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=DIST)
    parser.add_argument("--public-books", action="store_true", help="Allow an explicitly exported public library.")
    args = parser.parse_args()
    directory = args.directory
    found = set()
    for path in directory.rglob("*"):
        name = path.relative_to(directory).as_posix()
        if path.is_symlink():
            raise SystemExit(f"Unexpected symbolic link in Pages artifact: {name}")
        if path.is_file():
            public_book = args.public_books and (
                name in {"books/catalog.json", ".nojekyll"} or BOOK_FILE.fullmatch(name)
            )
            if name not in PUBLIC and not BUNDLED.fullmatch(name) and not public_book:
                raise SystemExit(f"Unexpected file in Pages artifact: {name}")
            found.add(name)
    if missing := PUBLIC - found:
        raise SystemExit(f"Missing files in Pages artifact: {', '.join(sorted(missing))}")
    if args.public_books and "books/catalog.json" not in found:
        raise SystemExit("Missing public book catalog.")
    print(f"Pages artifact contains {len(found)} allowed public files.")


if __name__ == "__main__":
    main()
