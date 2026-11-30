#!/usr/bin/env python3
"""Prepare, translate, validate, and package a private EPUB for Reading Room."""

import argparse
import hashlib
import json
import re
import sys
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

from translate_book import import_reviewed, lookup, read_json, translate_local

REPO = Path(__file__).resolve().parents[1]
SAFE_EXTERNAL = {"http", "https", "mailto", "tel"}


def private_path(value):
    path = Path(value).expanduser().resolve()
    if path.is_relative_to(REPO):
        raise argparse.ArgumentTypeError("Keep EPUB files, book work directories, and packages outside the repository.")
    return path


class Chapter(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.ids = Counter()
        self.text = []
        self.links = []
        self.resources = set()
        self.errors = []
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_data(self, data):
        self.text.append(data)

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if value := attributes.get("id"):
            self.ids[value] += 1
        if value := attributes.get("data-resource"):
            self.resources.add(value)
        if tag in {"script", "object", "iframe", "embed", "form", "style", "link", "base", "input"}:
            self.errors.append(f"unsupported or executable tag <{tag}>")
        if any(name.startswith("on") or name in {"srcdoc", "srcset", "style"} for name in attributes):
            self.errors.append(f"unsupported attribute on <{tag}>")
        if attributes.get("src"):
            self.errors.append(f"unbundled src on <{tag}>")
        if "data-chapter" in attributes:
            self.links.append((attributes["data-chapter"], attributes.get("data-fragment")))
        if tag == "a" and (href := attributes.get("href")):
            if attributes.get("data-chapter"):
                if not href.startswith("#"):
                    self.errors.append("unsafe internal hyperlink")
            elif urlsplit(href).scheme.lower() not in SAFE_EXTERNAL:
                self.errors.append("unresolved or unsafe hyperlink")


def package_file(work, name):
    if not isinstance(name, str) or not name or "\\" in name or name.startswith("/") or ":" in name or "\x00" in name:
        raise ValueError(f"Invalid package path: {name!r}")
    relative = PurePosixPath(name)
    if ".." in relative.parts or relative.as_posix() != name:
        raise ValueError(f"Unsafe or noncanonical package path: {name}")
    path = work.joinpath(*relative.parts).resolve()
    if not path.is_relative_to(work) or not path.is_file():
        raise ValueError(f"Missing package resource: {name}")
    return path


def flatten(nodes):
    for node in nodes:
        yield node
        yield from flatten(node.get("children", []))


def coverage(work, units):
    translated, rows = lookup(work, units)
    sections = Counter()
    complete = Counter()
    for unit in units:
        section = unit["id"].split(":", 1)[0]
        sections[section] += 1
        if unit["id"] in translated:
            complete[section] += 1
    report_source = read_json(work / "prepare-report.json")
    protected = report_source.get("protected", report_source.get("protectedUnits", 0))
    if isinstance(protected, dict):
        protected = sum(protected.values())
    elif isinstance(protected, list):
        protected = len(protected)
    return {
        "translation": {
            "translatable": len(units),
            "translated": len(translated),
            "reviewed": sum(rows[key]["reviewed"] for key in translated),
            "machine": sum(not rows[key]["reviewed"] for key in translated),
            "protected": protected,
            "incomplete": len(units) - len(translated),
            "needsReview": [key for key in translated if not rows[key]["reviewed"]],
            "rejected": {key: row["error"] for key, row in rows.items() if row["error"]},
            "sections": {key: {"translatable": count, "translated": complete[key]} for key, count in sections.items()},
        },
        "source": report_source,
    }


def render(work, *, partial=False):
    from epub_prepare import render_translation

    units = read_json(work / "units.json")
    translated, _ = lookup(work, units)
    render_translation(work, translated, include_partial=partial)
    return units


def digest_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def compare_source(epub, report, chapters):
    from epub_prepare import local, parse_xml

    if digest_file(epub) != report["sourceSha256"]:
        raise ValueError("EPUB checksum differs from the prepared source")
    matched = []
    mismatched = []

    def normalized(text):
        return re.sub(r"[\s\u200b\u00ad]", "", text)

    with ZipFile(epub) as zip_file:
        for section in report["spine"]:
            section_id = section["sectionId"]
            root = parse_xml(zip_file.read(section["path"]))
            body = next((node for node in root.iter() if local(node.tag) == "body"), root)
            english = chapters.get(("en", section_id))
            if english and normalized("".join(body.itertext())) == normalized("".join(english.text)):
                matched.append(section_id)
            else:
                mismatched.append(section_id)
    return {"matched": matched, "mismatched": mismatched}


def validate(work, *, allow_incomplete=False, epub=None):
    manifest = read_json(package_file(work, "manifest.json"))
    units = read_json(work / "units.json")
    report = coverage(work, units)
    errors = []
    chapters = {}
    package_paths = {"manifest.json"}
    section_ids = set()
    languages = manifest["languages"]
    if manifest["schemaVersion"] != 1 or languages not in (["en"], ["en", "fa"]):
        errors.append("Invalid manifest schema or language list")

    for section in manifest["readingOrder"]:
        section_id = section["id"]
        if section_id in section_ids:
            errors.append(f"Duplicate section ID: {section_id}")
        section_ids.add(section_id)
        for language in languages:
            name = section["files"].get(language)
            try:
                if not section["title"].get(language):
                    raise ValueError(f"Missing section title for {language}")
                chapter = Chapter(package_file(work, name))
            except (ValueError, OSError) as error:
                errors.append(f"{section_id}/{language}: {error}")
                continue
            package_paths.add(name)
            package_paths.update(chapter.resources)
            chapters[language, section_id] = chapter
            errors.extend(f"{section_id}/{language}: {error}" for error in chapter.errors)
            errors.extend(f"{section_id}/{language}: duplicate ID {key}" for key, count in chapter.ids.items() if count > 1)
            english = chapters.get(("en", section_id))
            if language == "fa" and english and (
                chapter.ids != english.ids or Counter(chapter.links) != Counter(english.links)
                or chapter.resources != english.resources
            ):
                errors.append(f"{section_id}: localized IDs, links or resources differ")
            if language == "en" and not chapter.ids:
                errors.append(f"{section_id}: no addressable reading blocks")

        seen_figures = set()
        for figure in section.get("figures", []):
            figure_id = figure["id"]
            if figure_id in seen_figures:
                errors.append(f"{section_id}: repeated figure {figure_id}")
            seen_figures.add(figure_id)
            package_paths.add(figure["src"])
            for language in languages:
                chapter = chapters.get((language, section_id))
                if not chapter or figure_id not in chapter.ids:
                    errors.append(f"{section_id}/{language}: missing figure target {figure_id}")
                if not figure.get("caption", {}).get(language):
                    errors.append(f"{section_id}/{language}: missing caption for {figure_id}")

    if manifest.get("cover"):
        package_paths.add(manifest["cover"])
    for name in sorted(package_paths):
        try:
            package_file(work, name)
        except ValueError as error:
            errors.append(str(error))

    def require_target(language, section, fragment, origin):
        target = chapters.get((language, section))
        if target is None or (fragment and fragment not in target.ids):
            errors.append(f"{origin}: missing {language} target {section}#{fragment or ''}")

    toc = list(flatten(manifest["toc"]))
    for node in toc:
        for language in languages:
            section_id = node.get("sectionId")
            if section_id:
                require_target(language, section_id, node.get("fragment"), "TOC")
            if not node.get("label", {}).get(language):
                errors.append(f"TOC missing {language} label for {section_id or 'a group'}")
    link_count = sum(len(chapter.links) for chapter in chapters.values())
    for (language, section_id), chapter in chapters.items():
        for target_section, target_id in chapter.links:
            require_target(language, target_section, target_id, section_id)

    incomplete = report["translation"]["incomplete"]
    if incomplete and not allow_incomplete:
        errors.append(f"{incomplete} Persian units are missing. Resume translation or use --allow-incomplete for a preview.")
    if len(languages) == 2 and bool(incomplete) != (manifest.get("translationStatus") == "partial"):
        errors.append("Persian preview status does not match translation coverage")
    if not allow_incomplete and "fa" not in languages:
        errors.append("No complete Persian rendition was built")
    source_manifest = read_json(work / "manifest.en.json")
    if [section["id"] for section in manifest["readingOrder"]] != [
        section["id"] for section in source_manifest["readingOrder"]
    ]:
        errors.append("Reading order differs from the source spine")
    toc_targets = lambda entries: [(node.get("sectionId"), node.get("fragment")) for node in flatten(entries)]
    if toc_targets(manifest["toc"]) != toc_targets(source_manifest["toc"]):
        errors.append("TOC targets differ from the source navigation")
    if epub is not None:
        source_text = compare_source(epub, report["source"], chapters)
        report["englishSourceText"] = source_text
        if source_text["mismatched"]:
            errors.append(f"English text differs from EPUB in: {', '.join(source_text['mismatched'])}")
    report.update({
        "spineEntries": len(section_ids),
        "tocEntries": len(toc),
        "languages": languages,
        "translationStatus": manifest.get("translationStatus", "english"),
        "internalLinksAcrossRenditions": link_count,
        "figures": {section["id"]: len(section.get("figures", [])) for section in manifest["readingOrder"]
                    if "figures" in section},
        "packagedFiles": len(package_paths),
        "errors": errors,
    })
    (work / "validation.json").write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    summary = {key: value for key, value in report.items() if key not in {"source", "translation", "errors"}}
    summary["translation"] = {key: value for key, value in report["translation"].items() if type(value) is int}
    print(json.dumps(summary, indent=2, ensure_ascii=False), flush=True)
    if errors:
        excerpt = "\n".join(errors[:15])
        raise ValueError(f"{len(errors)} validation error(s):\n{excerpt}")
    return package_paths


def pack(work, output, allow_incomplete):
    files = validate(work, allow_incomplete=allow_incomplete)
    if output == work / "manifest.json" or output.suffix.lower() != ".zip":
        raise ValueError("The output package path must end with .zip")
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(prefix=".book-", suffix=".zip", dir=output.parent, delete=False) as temp:
        temporary = Path(temp.name)
    try:
        temporary.chmod(0o600)
        with ZipFile(temporary, "w", compression=ZIP_DEFLATED, compresslevel=6) as zip_file:
            for name in sorted(files, key=lambda name: (name != "manifest.json", name)):
                zip_file.write(package_file(work, name), name)
        with ZipFile(temporary) as zip_file:
            if corrupt := zip_file.testzip():
                raise ValueError(f"ZIP checksum failed for {corrupt}")
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"Package: {output}\nSHA-256: {digest_file(output)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    prepare_cmd = commands.add_parser("prepare", help="Extract the EPUB and write a versioned source manifest")
    prepare_cmd.add_argument("--epub", type=private_path, required=True)
    prepare_cmd.add_argument("--id", required=True)
    prepare_cmd.add_argument("--work", type=private_path, required=True)
    prepare_cmd.add_argument("--edition")
    prepare_cmd.add_argument("--content-version", default="1")
    prepare_cmd.add_argument("--chapter-figures", action="store_true")

    translate = commands.add_parser("translate", help="Generate or import Persian translation and save progress")
    translate.add_argument("--book", type=private_path, required=True)
    translate.add_argument("--to", choices=["fa"], required=True)
    method = translate.add_mutually_exclusive_group(required=True)
    method.add_argument("--input", type=private_path, help="JSON mapping unit IDs or exact source strings to Persian")
    method.add_argument("--model", help="An installed local Ollama model")
    method.add_argument("--render-only", action="store_true", help="Regenerate rendition using saved translations")
    translate.add_argument("--ollama-url", default="http://127.0.0.1:11434")
    translate.add_argument("--resume", action="store_true", help="Skip accepted source versions")
    translate.add_argument("--limit", type=int, help="Maximum pending units to process in this run")
    translate.add_argument("--select", help="Regex to select source, context, or unit ID")
    translate.add_argument("--batch-chars", type=int, default=2200)
    translate.add_argument("--jobs", type=int, default=1, help="Parallel requests to the local Ollama server")
    translate.add_argument("--allow-incomplete", action="store_true", help="Render an explicitly labeled Persian preview")

    for name in ("validate", "pack"):
        command = commands.add_parser(name)
        command.add_argument("--book", type=private_path, required=True)
        command.add_argument("--allow-incomplete", action="store_true", help="Permit an English or partial Persian package")
        if name == "pack":
            command.add_argument("--out", type=private_path, required=True)
        else:
            command.add_argument("--epub", type=private_path, help="Compare English text with the original EPUB")

    args = parser.parse_args()
    if args.command == "prepare":
        from epub_prepare import prepare

        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,79}", args.id):
            raise ValueError("Use a lowercase ID of up to 80 letters, digits and hyphens")
        prepare(args.epub, args.id, args.work, edition=args.edition, content_version=args.content_version,
                chapter_figures=args.chapter_figures)
        print(f"Prepared: {args.work}", flush=True)
    elif args.command == "translate":
        units = read_json(args.book / "units.json")
        if args.input:
            import_reviewed(args.book, units, args.input)
        elif args.model:
            translate_local(args.book, units, args)
        render(args.book, partial=args.allow_incomplete)
        totals = coverage(args.book, units)["translation"]
        print(f"Persian: {totals['translated']}/{totals['translatable']} accepted, "
              f"{totals['reviewed']} reviewed, {totals['incomplete']} pending.", flush=True)
    elif args.command == "validate":
        validate(args.book, allow_incomplete=args.allow_incomplete, epub=args.epub)
    elif args.command == "pack":
        pack(args.book, args.out, args.allow_incomplete)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, OSError, KeyError) as error:
        sys.exit(f"Error: {error}")
    except KeyboardInterrupt:
        sys.exit("Interrupted. Accepted Persian units are saved and can be resumed.")
