#!/usr/bin/env python3
"""Create a small, self-authored book used in the import and reading tests."""

from argparse import ArgumentParser
from pathlib import Path
import struct
import zipfile
import zlib


MIMETYPE = "application/epub+zip"
TITLE = "A Short Guide to Durable Logs"


def xhtml(title, body):
    return f'''<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en">
  <head><title>{title}</title></head>
  <body>{body}</body>
</html>'''


def commit_window():
    width, height = 560, 170

    def chunk(name, data):
        checksum = zlib.crc32(name + data)
        return struct.pack(">I", len(data)) + name + data + struct.pack(">I", checksum)

    def pixel(x, y):
        if (25 <= x <= 222 or 338 <= x <= 535) and 42 <= y <= 128:
            return (22, 91, 83) if x < 280 else (51, 122, 108)
        if 222 <= x <= 338 and (abs(y - 85) <= 2 or (320 <= x <= 338 and abs(y - 85) == 338 - x)):
            return (40, 60, 65)
        return (239, 244, 239)

    rows = bytearray()
    for y in range(height):
        rows.append(0)
        for x in range(width):
            rows.extend(pixel(x, y))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def make_epub(output):
    output.parent.mkdir(parents=True, exist_ok=True)
    container = '''<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>'''
    opf = f'''<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:593be09b-034a-4dfa-81a5-739a54323625</dc:identifier>
    <dc:title>{TITLE}</dc:title><dc:language>en</dc:language><dc:creator>Reading Room Examples</dc:creator>
    <meta property="dcterms:modified">2026-11-29T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="preface" href="preface.xhtml" media-type="application/xhtml+xml"/>
    <item id="log" href="log.xhtml" media-type="application/xhtml+xml"/>
    <item id="recovery" href="recovery.xhtml" media-type="application/xhtml+xml"/>
    <item id="index" href="index.xhtml" media-type="application/xhtml+xml"/>
    <item id="commit-window" href="commit-window.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="preface"/><itemref idref="log"/><itemref idref="recovery"/><itemref idref="index"/></spine>
</package>'''
    nav = '''<nav epub:type="toc"><h1>Contents</h1><ol>
  <li><a href="preface.xhtml#preface-heading">Preface</a></li>
  <li><a href="log.xhtml#log-heading">The commit log</a><ol>
    <li><a href="log.xhtml#durability-mark">Durability boundaries</a></li>
    <li><a href="log.xhtml#fig-commit-window">Figure 1</a></li>
  </ol></li>
  <li><a href="index.xhtml#index-heading">Index</a></li>
</ol></nav>'''
    preface = '''<main><h1 id="preface-heading">Preface</h1>
  <p id="preface-intro">A log is a sequence of records. Each record describes a change that can be replayed.</p>
  <p>Read about <a href="log.xhtml#durability-mark">durability boundaries</a> before writing a recovery program.</p>
</main>'''
    log = '''<main epub:type="chapter"><h1 id="log-heading">The commit log</h1>
  <p id="append">Appending and syncing are distinct operations. A crash may happen between them.</p>
  <p id="boundary">A <span id="durability-mark">durability boundary</span> follows a successful <code>fsync</code> call.<a id="note-ref" href="#note-1" epub:type="noteref">1</a></p>
  <figure id="fig-commit-window">
    <img src="commit-window.png" alt="Two boxes connected by an arrow showing the transition from a pending record to a durable record."/>
    <figcaption>Figure 1. A synced record can be replayed after restarting.</figcaption>
  </figure>
  <p id="example-intro">This example appends a record and then syncs the file.</p>
  <pre id="example-code"><code>def append_and_sync(log_file, record, serialization_context, durable_checkpoint_position):
    log_file.write(serialize(record, serialization_context, durable_checkpoint_position))
    log_file.flush()
    os.fsync(log_file.fileno())</code></pre>
  <table id="states"><caption>Log states</caption>
    <thead><tr><th scope="col">Operation</th><th scope="col">Caller observation</th><th scope="col">After a successful sync</th><th scope="col">After a process restart</th><th scope="col">After a storage restart</th><th scope="col">Recommended action</th></tr></thead>
    <tbody><tr><td>Append</td><td>Visible to the current writer</td><td>Durable</td><td>Replayable</td><td>Replayable</td><td>Advance the checkpoint</td></tr></tbody>
  </table>
  <aside id="note-1" epub:type="footnote"><p>Sync requests depend on the guarantees offered by the storage device. <a href="#note-ref">Back to the paragraph</a></p></aside>
  <p><a href="recovery.xhtml#recovery-heading">Continue with recovery</a></p>
</main>'''
    recovery = '''<main epub:type="chapter"><h1 id="recovery-heading">Recovery</h1>
  <p id="replay">Find the latest checkpoint and replay the subsequent complete records in order.</p>
  <p>Stop at an incomplete record. Its checksum helps detect the interrupted write.</p>
  <p>Return to <a href="log.xhtml#fig-commit-window">the commit diagram</a> to review the write path.</p>
</main>'''
    index = '''<main><h1 id="index-heading">Index</h1>
  <ul><li><a href="log.xhtml#durability-mark">Durability boundary</a></li>
    <li><a href="recovery.xhtml#replay">Replay</a></li></ul>
</main>'''

    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as book:
        book.writestr("mimetype", MIMETYPE, compress_type=zipfile.ZIP_STORED)
        book.writestr("META-INF/container.xml", container)
        book.writestr("OPS/content.opf", opf)
        book.writestr("OPS/commit-window.png", commit_window())
        for name, title, content in [
            ("nav", "Contents", nav), ("preface", "Preface", preface), ("log", "The commit log", log),
            ("recovery", "Recovery", recovery), ("index", "Index", index),
        ]:
            book.writestr(f"OPS/{name}.xhtml", xhtml(title, content))


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    make_epub(parser.parse_args().out)
