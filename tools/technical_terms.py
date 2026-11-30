"""English spellings shared by the translation and rendering stages."""

import json
import re
from html import escape
from pathlib import Path

TERMS = json.loads(Path(__file__).with_name("glossary.json").read_text(encoding="utf-8"))
TERM = re.compile(
    r"(?<![A-Za-z0-9_])(?:"
    + "|".join(re.escape(term) for term in sorted(TERMS, key=len, reverse=True))
    + r")(?![A-Za-z0-9_])",
    re.I,
)


def isolate(text):
    parts = []
    cursor = 0
    for match in TERM.finditer(text):
        parts.append(escape(text[cursor:match.start()], quote=False))
        parts.append(f'<bdi dir="ltr" lang="en">{escape(match.group(), quote=False)}</bdi>')
        cursor = match.end()
    parts.append(escape(text[cursor:], quote=False))
    return "".join(parts)
