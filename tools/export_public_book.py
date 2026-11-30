#!/usr/bin/env python3
"""Export a Reading Room ZIP as public chapter and asset files for Pages."""

import argparse
from contextlib import contextmanager
import fcntl
from html.parser import HTMLParser
import json
from pathlib import Path
import re
from stat import S_IFMT, S_IFREG
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile
from zlib import error as DeflateError

from epub_prepare import APP_ID, BLOCKS, INLINE, MATH, MATH_ATTRIBUTES, safe_svg


CATALOG_NAME = "catalog.json"
MANIFEST_NAME = "manifest.json"
MANIFEST_FIELDS = set("""
schemaVersion id title titleFa edition contentVersion authors languages cover readingOrder
toc features translationStatus translationCoverage
""".split())
SAFE_VERSION = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,119}")
SECTION_PATH = re.compile(r"sections/(en|fa)/[a-z0-9][a-z0-9-]{0,119}\.html")
IMAGE_PATH = re.compile(r"assets/[a-z0-9][a-z0-9-]{0,179}\.(?:avif|gif|jpe?g|png|svg|webp)")
CHAPTER_ATTRIBUTES = set("""
alt class colspan data-anchor data-chapter data-fragment data-resource data-type
datetime dir height href id lang reversed role rowspan scope start title translate width xmlns
""".split())
EXTERNAL_SCHEMES = {"http", "https", "mailto", "tel"}
MIB = 1024 * 1024
MAX_ARCHIVE_SIZE = 512 * MIB
MAX_ENTRY_SIZE = 64 * MIB
MAX_EXPANDED_SIZE = 900 * MIB


def require(condition, message):
    if not condition:
        raise ValueError(message)


def segment(value, pattern):
    return isinstance(value, str) and pattern.fullmatch(value)


def text(value):
    return isinstance(value, str) and bool(value.strip())


def localized(value, languages):
    return isinstance(value, dict) and set(value) == set(languages) and all(text(item) for item in value.values())


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"Duplicate JSON property: {key}")
        result[key] = value
    return result


class StaticChapter(HTMLParser):
    def __init__(self, content):
        super().__init__()
        self.images = set()
        self.feed(content.decode("utf-8"))
        self.close()

    def handle_starttag(self, tag, attributes):
        require(tag in BLOCKS | INLINE | MATH, f"Unsupported static chapter element: {tag}")
        allowed = CHAPTER_ATTRIBUTES | MATH_ATTRIBUTES if tag in MATH else CHAPTER_ATTRIBUTES
        attrs = dict(attributes)
        require(len(attrs) == len(attributes) and set(attrs) <= allowed, f"Invalid static chapter attributes: {tag}")
        if "href" in attrs:
            href = attrs["href"]
            require(tag == "a" and text(href), "Invalid anchor in static chapter")
            if "data-chapter" in attrs:
                chapter = attrs["data-chapter"]
                require(segment(chapter, APP_ID) and href.startswith("#/read/"), "Invalid internal chapter link")
            else:
                require(urlsplit(href).scheme.lower() in EXTERNAL_SCHEMES, "Unsafe external anchor in static chapter")
        if "data-resource" in attrs:
            name = attrs["data-resource"]
            require(tag == "img" and segment(name, IMAGE_PATH), "Invalid static chapter image")
            self.images.add(name)
        if "xmlns" in attrs:
            require(tag == "math" and attrs["xmlns"] == "http://www.w3.org/1998/Math/MathML", "Unsupported namespace")

    def handle_decl(self, declaration):
        raise ValueError("Document declaration found in a static chapter")

    def unknown_decl(self, declaration):
        raise ValueError("Unsupported declaration found in a static chapter")

    def handle_comment(self, comment):
        raise ValueError("Unexpected comment in a static chapter")

    def handle_pi(self, data):
        raise ValueError("Processing instruction found in a static chapter")


def catalog_item(manifest):
    fields = ("id", "title", "titleFa", "edition", "authors", "contentVersion", "cover")
    row = {key: manifest[key] for key in fields if key in manifest}
    row["readingOrder"] = [{"id": section["id"], "title": section["title"]} for section in manifest["readingOrder"]]
    return row


def inspect_manifest(manifest):
    require(isinstance(manifest, dict) and set(manifest) <= MANIFEST_FIELDS, "Unexpected manifest properties")
    require(type(manifest.get("schemaVersion")) is int and manifest["schemaVersion"] == 1, "Unsupported book schema")
    require(segment(manifest.get("id"), APP_ID), "Invalid book identifier")
    require(segment(manifest.get("contentVersion"), SAFE_VERSION), "Invalid content version")
    require(text(manifest.get("title")), "Missing book title")
    for optional in ("titleFa", "edition"):
        require(optional not in manifest or text(manifest[optional]), f"Invalid {optional}")
    require(isinstance(manifest.get("authors"), list) and all(text(value) for value in manifest["authors"]), "Invalid authors")
    languages = manifest.get("languages")
    require(languages in (["en"], ["en", "fa"]), "Invalid book languages")
    status = manifest.get("translationStatus")
    require(status in (None, "partial", "complete"), "Invalid translation status")
    require(status is None or "fa" in languages, "Translation status requires Persian content")
    counts = manifest.get("translationCoverage")
    if counts is not None:
        require(
            isinstance(counts, dict) and set(counts) == {"translated", "total"}
            and all(type(value) is int for value in counts.values())
            and 0 <= counts["translated"] <= counts["total"],
            "Invalid translation coverage",
        )
        require((counts["translated"] < counts["total"]) == (status == "partial"), "Inconsistent translation coverage")
    require(isinstance(manifest.get("features"), list) and all(text(value) for value in manifest["features"]), "Invalid features")
    require(isinstance(manifest.get("toc"), list), "Missing table of contents")
    reading_order = manifest.get("readingOrder")
    require(isinstance(reading_order, list) and reading_order, "Missing reading order")
    sections = set()
    chapter_paths = set()
    images = set()
    if "cover" in manifest:
        require(segment(manifest["cover"], IMAGE_PATH), "Invalid cover path")
        images.add(manifest["cover"])
    for section in reading_order:
        require(isinstance(section, dict) and set(section) <= {"id", "title", "files", "figures"}, "Unexpected reading order properties")
        identifier = section.get("id")
        require(segment(identifier, APP_ID) and identifier not in sections, "Invalid or duplicate section identifier")
        sections.add(identifier)
        require(localized(section.get("title"), languages), f"Invalid title for section {identifier}")
        paths = section.get("files")
        require(isinstance(paths, dict) and set(paths) == set(languages), f"Invalid renditions for section {identifier}")
        for language, name in paths.items():
            require(segment(name, SECTION_PATH) and name.startswith(f"sections/{language}/") and name not in chapter_paths, f"Invalid or duplicate chapter path: {name!r}")
            chapter_paths.add(name)
        figures = section.get("figures", [])
        require(isinstance(figures, list), "Invalid figure list")
        for figure in figures:
            require(isinstance(figure, dict) and set(figure) == {"id", "src", "number", "caption", "alt"}, "Unexpected figure properties")
            require(segment(figure.get("src"), IMAGE_PATH), "Invalid figure path")
            images.add(figure["src"])
    stack = list(manifest["toc"])
    while stack:
        item = stack.pop()
        require(isinstance(item, dict) and set(item) <= {"label", "sectionId", "fragment", "children"}, "Unexpected table of contents properties")
        require(localized(item.get("label"), languages), "Invalid table of contents label")
        children = item.get("children")
        identifier = item.get("sectionId")
        require(isinstance(children, list), "Invalid table of contents children")
        if identifier is None:
            require(bool(children), "Table of contents group is empty")
        else:
            require(isinstance(identifier, str) and identifier in sections, "Invalid table of contents destination")
        require("fragment" not in item or identifier and text(item["fragment"]), "Invalid table of contents fragment")
        stack.extend(children)
    return chapter_paths, images


def inspect_entries(archive):
    entries = {}
    expanded_size = 0
    for entry in archive.infolist():
        name = entry.orig_filename
        require(
            name == entry.filename and (name == MANIFEST_NAME or segment(name, SECTION_PATH) or segment(name, IMAGE_PATH)),
            f"Unsupported package file: {name!r}",
        )
        mode = S_IFMT(entry.external_attr >> 16)
        require(not entry.is_dir() and mode in (0, S_IFREG) and not entry.flag_bits & 1, f"Invalid ZIP file type: {name}")
        require(entry.compress_type in (ZIP_STORED, ZIP_DEFLATED) and entry.file_size <= MAX_ENTRY_SIZE, f"Unsupported ZIP entry: {name}")
        expanded_size += entry.file_size
        require(expanded_size <= MAX_EXPANDED_SIZE, "Expanded package exceeds the reader's size limit")
        require(name not in entries, f"Duplicate ZIP member: {name}")
        entries[name] = entry
    require(MANIFEST_NAME in entries, "Package manifest is missing")
    return entries


def export_files(package, staged):
    staged.mkdir()
    with ZipFile(package) as archive:
        entries = inspect_entries(archive)
        manifest = json.loads(archive.read(entries[MANIFEST_NAME]), object_pairs_hook=unique_fields)
        chapter_paths, package_images = inspect_manifest(manifest)
        public_images = {manifest["cover"]} if "cover" in manifest else set()
        removed_figures = sum(len(section.pop("figures", [])) for section in manifest["readingOrder"])
        manifest["features"] = [feature for feature in manifest["features"] if feature != "chapter-figures"]
        (staged / MANIFEST_NAME).write_text(
            json.dumps(manifest, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8",
        )
        for name in sorted(chapter_paths):
            require(name in entries, f"Missing chapter file: {name}")
            data = archive.read(entries[name])
            public_images.update(StaticChapter(data).images)
            target = staged / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        package_images.update(public_images)
        expected = {MANIFEST_NAME} | chapter_paths | package_images
        require(set(entries) == expected, "Archive contains missing or unreferenced public content")
        for name in sorted(package_images):
            data = archive.read(entries[name])
            if name not in public_images:
                continue
            if name.endswith(".svg"):
                require(data == safe_svg(data), f"SVG must be prepared before public export: {name}")
            target = staged / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
    return manifest, len(chapter_paths), len(public_images), removed_figures


def read_catalog(out):
    catalog_path = out / CATALOG_NAME
    require(not catalog_path.is_symlink(), "Catalog must be a regular file")
    if not catalog_path.exists():
        return []
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"), object_pairs_hook=unique_fields)
    require(
        isinstance(catalog, dict) and catalog.get("schemaVersion") == 1 and isinstance(catalog.get("books"), list),
        "Invalid existing public catalog",
    )
    books = catalog["books"]
    ids = set()
    for item in books:
        require(isinstance(item, dict) and segment(item.get("id"), APP_ID) and item["id"] not in ids, "Invalid existing catalog book identifier")
        ids.add(item["id"])
    return books


@contextmanager
def lock_export(out):
    lock_path = out.parent / f".{out.name}.export.lock"
    with lock_path.open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def publish_staging(staged, out, manifest):
    book = out / manifest["id"]
    version = book / manifest["contentVersion"]
    for directory in (out, book, version):
        require(not directory.is_symlink() and (not directory.exists() or directory.is_dir()), f"Invalid public destination: {directory}")
    books = read_catalog(out)
    item = catalog_item(manifest)
    if any(entry["id"] == item["id"] for entry in books):
        books = [item if entry["id"] == item["id"] else entry for entry in books]
    else:
        books.append(item)
    catalog = {"schemaVersion": 1, "books": books}
    catalog_staged = staged.parent / CATALOG_NAME
    catalog_staged.write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    backup = staged.parent / "previous-version"
    book.mkdir(parents=True, exist_ok=True)
    if version.exists():
        version.rename(backup)
    try:
        staged.rename(version)
        catalog_staged.replace(out / CATALOG_NAME)
    except BaseException:
        if version.exists():
            version.rename(staged)
        if backup.exists():
            backup.rename(version)
        raise


def export(package, out):
    package = Path(package)
    require(package.stat().st_size <= MAX_ARCHIVE_SIZE, "Package exceeds the reader's size limit")
    out = Path(out).absolute()
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=f".{out.name}-", dir=out.parent) as scratch:
        staged = Path(scratch) / "version"
        manifest, chapters, images, removed_figures = export_files(package, staged)
        with lock_export(out):
            publish_staging(staged, out, manifest)
    summary = {
        "root": str(out),
        "book": manifest["id"],
        "contentVersion": manifest["contentVersion"],
        "sections": len(manifest["readingOrder"]),
        "chapterFiles": chapters,
        "images": images,
        "removedGalleryEntries": removed_figures,
        "translationStatus": manifest.get("translationStatus", "english"),
        "translationCoverage": manifest.get("translationCoverage"),
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return summary


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--package", required=True, type=Path, help="source .book.zip")
    cli.add_argument("--out", required=True, type=Path, help="public books directory, containing catalog.json")
    args = cli.parse_args()
    try:
        export(args.package, args.out)
    except (BadZipFile, DeflateError, OSError, ValueError, ParseError) as error:
        print(f"Book export failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
