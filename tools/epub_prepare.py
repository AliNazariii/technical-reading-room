"""Turn an EPUB into the private, static inputs for a reading-room package."""

from __future__ import annotations

from collections import Counter
from hashlib import sha256
from html import escape
from html.parser import HTMLParser
import json
from pathlib import Path, PurePosixPath
import posixpath
import re
import shutil
from struct import unpack
from urllib.parse import quote, unquote, urlsplit
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from technical_terms import isolate


BLOCKS = set("""
article aside blockquote caption dd details div dl dt figcaption figure footer h1 h2
h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td th thead
tfoot tr ul
""".split())
INLINE = set("""
a abbr b bdi bdo br cite code del dfn em i img ins kbd mark q rp rt ruby s samp
small span strong sub sup time u var wbr
""".split())
MATH = set("""
math maction menclose merror mfenced mfrac mi mmultiscripts mn mo mover mpadded
mphantom mprescripts mroot mrow ms mspace msqrt mstyle msub msubsup msup mtable
mtd mtext mtr munder munderover none semantics
""".split())
MATH_ATTRIBUTES = set("""
accent accentunder align columnalign columnlines columnspacing display displaystyle
fence form linethickness mathvariant maxsize minsize movablelimits notation rowalign
rowlines rowspacing scriptlevel separator stretchy symmetric
""".split())
DROP = set("""
annotation annotation-xml applet audio base button embed form iframe input link meta
object script select source style textarea video
""".split())
VOID = {"br", "hr", "img", "wbr"}
IMAGE_TYPES = {".avif", ".gif", ".jpeg", ".jpg", ".png", ".svg", ".webp"}
SVG_NAMESPACE = "http://www.w3.org/2000/svg"
SVG_TAGS = set("""
svg circle clipPath defs desc ellipse g line linearGradient marker mask path pattern
polygon polyline radialGradient rect stop symbol text textPath title tspan use
""".split())
SVG_ATTRIBUTES = set("""
id viewBox preserveAspectRatio width height x y x1 x2 y1 y2 cx cy r rx ry d
points transform clip-path clip-rule fill fill-opacity fill-rule stroke stroke-width
stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-opacity
font-family font-size font-style font-weight text-anchor dominant-baseline dx dy
letter-spacing marker-start marker-mid marker-end markerHeight markerWidth markerUnits
orient refX refY color stop-color stop-opacity offset gradientTransform gradientUnits
spreadMethod mask maskContentUnits maskUnits patternContentUnits patternTransform
patternUnits opacity vector-effect
""".split())
POSITION_BLOCKS = (BLOCKS - {"tbody", "thead", "tfoot", "tr", "hr"}) | {"img", "math"}
APP_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,119}$")
MARKER = re.compile(r"\[\[([OCX])(\d+)\]\]")
TEMPLATE_TOKEN = re.compile("\ue000read-local-(\\d+)\ue001")
VISIBLE_TEXT = re.compile(r"[^\W\d_]", re.UNICODE)
LITERAL = re.compile(
    r"(?:https?://|mailto:)[^\s<>\[\]“”]+|"
    r"\b10\.\d{4,9}/[^\s<>\[\]“”]+|"
    r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|"
    r"\b(?:[a-z0-9-]+\.)+(?:com|org|net|edu|io|cc|dev|ai)(?:/[^\s<>\[\]“”]+)?|"
    r"(?<![\w])(?:[$€£]?\d+(?:[,.:/-]\d+)*(?:[%×]|[ \u00a0]?(?:MiB|GiB|KiB|GB|MB|KB|ms|μs|ns)\b)?)(?![\w])",
    re.IGNORECASE,
)
NUMBERED_FIGURE = re.compile(r"\bFigure\s+(\d+[.–-]\d+|\d+[a-z]?)\b", re.I)
EPUB_TYPE = "{http://www.idpf.org/2007/ops}type"
XML_LANG = "{http://www.w3.org/XML/1998/namespace}lang"


def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def compact(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def plain(element: ET.Element | None) -> str:
    return compact("".join(element.itertext())) if element is not None else ""


def parse_xml(source: bytes) -> ET.Element:
    if re.search(rb"<!\s*ENTITY", source, flags=re.IGNORECASE):
        raise ValueError("EPUB XML entity declarations are unsupported")
    return ET.fromstring(source)


def safe_svg(data: bytes) -> bytes:
    root = parse_xml(data)
    if root.tag != f"{{{SVG_NAMESPACE}}}svg":
        raise ValueError("SVG has no valid document element")

    def copy(node: ET.Element) -> ET.Element:
        result = ET.Element(local(node.tag))
        for qualified, value in node.attrib.items():
            if qualified in SVG_ATTRIBUTES and (
                "url(" not in value.lower()
                or re.fullmatch(r"url\(#[\w.:-]+\)", value)
            ):
                result.set(qualified, value)
            elif local(qualified) == "href" and re.fullmatch(r"#[\w.:-]+", value):
                result.set("href", value)
        result.text = node.text
        for child in node:
            if child.tag.startswith(f"{{{SVG_NAMESPACE}}}") and local(child.tag) in SVG_TAGS:
                item = copy(child)
                item.tail = child.tail
                result.append(item)
        return result

    result = copy(root)
    result.set("xmlns", SVG_NAMESPACE)
    return ET.tostring(result, encoding="utf-8")


def internal_path(base: str, value: str) -> tuple[str, str] | None:
    try:
        url = urlsplit(value)
    except ValueError:
        return None
    if url.scheme or url.netloc or url.path.startswith("/") or "\\" in url.path:
        return None
    path = posixpath.normpath(posixpath.join(posixpath.dirname(base), unquote(url.path))) if url.path else base
    if path == ".." or path.startswith("../") or path.startswith("/") or "\\" in path or "\x00" in path:
        return None
    return path, unquote(url.fragment)


def write_json(path: Path, data: object) -> None:
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def slug(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")[:96]


def document_id(path: str, used: set[str]) -> str:
    short = slug(PurePosixPath(path).stem)
    if not short or short in used:
        short = f"{short or 'section'}-{sha256(path.encode()).hexdigest()[:12]}"
    used.add(short)
    return short


def append_text(target: ET.Element, text: str | None) -> None:
    if text:
        if len(target):
            target[-1].tail = (target[-1].tail or "") + text
        else:
            target.text = (target.text or "") + text


def html_attributes(attributes: dict[str, str]) -> str:
    return "".join(f' {name}="{escape(value, quote=True)}"' for name, value in attributes.items())


def html_element(node: ET.Element) -> str:
    start = f"<{node.tag}{html_attributes(node.attrib)}>"
    if node.tag in VOID:
        return start
    children = "".join(html_element(child) + escape(child.tail or "", quote=False) for child in node)
    return f"{start}{escape(node.text or '', quote=False)}{children}</{node.tag}>"


class TextOnly(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_data(self, data: str) -> None:
        self.parts.append(data)


def html_text(fragment: str) -> str:
    reader = TextOnly()
    reader.feed(fragment)
    return compact("".join(reader.parts))


class BookSource:
    def __init__(self, archive: ZipFile, book_id: str, work: Path) -> None:
        self.archive = archive
        self.book_id = book_id
        self.work = work
        self.paths = set(archive.namelist())
        self.documents: dict[str, ET.Element] = {}
        self.addresses: dict[str, str] = {}
        self.targets: dict[str, set[str]] = {}
        self.referenced: dict[str, set[str]] = {}
        self.asset_map: dict[str, str] = {}
        self.asset_dimensions: dict[str, tuple[int, int]] = {}
        self.issues: list[dict[str, str]] = []
        self.links: list[dict[str, str]] = []

    def issue(self, source: str, value: str, reason: str) -> None:
        self.issues.append({"source": source, "value": value, "reason": reason})

    def read_xml(self, path: str) -> ET.Element:
        return parse_xml(self.archive.read(path))

    def asset(self, document: str, target: str) -> str | None:
        resolved = internal_path(document, target)
        suffix = PurePosixPath(resolved[0]).suffix.lower() if resolved else ""
        if not resolved or resolved[0] not in self.paths or suffix not in IMAGE_TYPES:
            self.issue(document, target, "missing or unsupported image")
            return None
        path = resolved[0]
        if path not in self.asset_map:
            digest = sha256(path.encode()).hexdigest()[:12]
            basename = slug(PurePosixPath(path).stem) or "image"
            relative = f"assets/{basename}-{digest}{suffix}"
            if suffix == ".svg":
                try:
                    svg = safe_svg(self.archive.read(path))
                except (ValueError, ET.ParseError) as error:
                    self.issue(document, target, f"invalid SVG: {error}")
                    return None
                (self.work / relative).write_bytes(svg)
            else:
                with self.archive.open(path) as content, (self.work / relative).open("wb") as destination:
                    header = content.read(24)
                    if suffix == ".png" and len(header) == 24 and header[:16] == b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR":
                        self.asset_dimensions[relative] = unpack(">II", header[16:24])
                    destination.write(header)
                    shutil.copyfileobj(content, destination)
            self.asset_map[path] = relative
        return self.asset_map[path]

    def link(self, document: str, value: str) -> dict[str, str]:
        try:
            url = urlsplit(value)
        except ValueError:
            self.issue(document, value, "invalid link")
            return {}
        if url.scheme.lower() in {"http", "https", "mailto"}:
            return {"href": value}
        if not url.scheme and url.netloc:
            return {"href": "https:" + value}
        resolved = internal_path(document, value)
        if not resolved or resolved[0] not in self.addresses:
            self.issue(document, value, "unsupported link" if url.scheme else "missing reading-order destination")
            return {}
        path, fragment = resolved
        if fragment and fragment not in self.targets[path]:
            self.issue(document, value, "missing fragment")
            return {}
        section_id = self.addresses[path]
        link = {"data-chapter": section_id, "href": f"#/read/{self.book_id}/{section_id}"}
        if fragment:
            link["data-fragment"] = fragment
            link["href"] += "/" + quote(fragment, safe="")
        self.links.append({"source": self.addresses.get(document, document), "sectionId": section_id, "fragment": fragment})
        return link

    def sanitize(self, document: str, original: ET.Element, parent: ET.Element) -> None:
        tag = local(original.tag)
        if tag in DROP:
            append_text(parent, original.tail)
            return
        identity = original.get("id") or (original.get("name") if tag == "a" else None)
        classes = original.get("class", "").split()
        attrs: dict[str, str] = {}
        if identity and ("koboSpan" not in classes or identity in self.referenced.get(document, ())):
            attrs["id"] = identity
        classes = [part for part in classes if part != "koboSpan" and re.fullmatch(r"[a-zA-Z0-9_:.-]+", part)]
        if classes:
            attrs["class"] = " ".join(classes)
        for name in ("data-type", "role", "title", "lang", "dir", "start", "reversed", "colspan", "rowspan", "scope", "datetime"):
            value = original.get(name)
            if name == "lang":
                value = value or original.get(XML_LANG)
            if name == "data-type":
                value = value or original.get(EPUB_TYPE)
            if value is not None:
                attrs[name] = value
        if original.get("translate") == "no":
            attrs["translate"] = "no"
        if tag in {"pre", "code", "kbd", "math", "samp"}:
            attrs["dir"] = "ltr"
        if tag == "math":
            attrs["xmlns"] = "http://www.w3.org/1998/Math/MathML"
        if tag in MATH:
            attrs.update((name, value) for name, value in original.attrib.items() if name in MATH_ATTRIBUTES)
        if tag == "img":
            resource = self.asset(document, original.get("src", ""))
            if resource:
                attrs["data-resource"] = resource
                attrs["alt"] = original.get("alt", "")
                dimensions = self.asset_dimensions.get(resource)
                for index, name in enumerate(("width", "height")):
                    number = original.get(name, "")
                    if number.isdecimal():
                        attrs[name] = number
                    elif dimensions:
                        attrs[name] = str(dimensions[index])
            else:
                tag = "span"
                append_text(parent, original.get("alt"))
        if tag == "a":
            href = original.get("href")
            if href:
                attrs.update(self.link(document, href))
            if "href" not in attrs:
                tag = "span"
            elif attrs.get("data-type") == "noteref":
                attrs["role"] = "doc-noteref"
        data_type = attrs.get("data-type")
        if data_type == "footnote":
            attrs["role"] = "doc-footnote"
        if tag not in BLOCKS | INLINE | MATH:
            tag = "span"
        if tag == "span" and not attrs:
            append_text(parent, original.text)
            for child in original:
                self.sanitize(document, child, parent)
            append_text(parent, original.tail)
            return
        safe = ET.SubElement(parent, tag, attrs)
        safe.text = original.text
        for child in original:
            self.sanitize(document, child, safe)
        safe.tail = original.tail


def normalize_figures(root: ET.Element) -> None:
    for figure in root.iter("figure"):
        children = list(figure)
        if len(children) == 1:
            inner = children[0]
            if "figure" in inner.get("class", "").split() and not (figure.get("id") and inner.get("id")):
                figure.attrib = inner.attrib | figure.attrib
                figure.text = (figure.text or "") + (inner.text or "")
                figure.remove(inner)
                figure.extend(inner)
                append_text(figure, inner.tail)
        if figure.find("figcaption") is None:
            caption = figure.find("h6")
            if caption is None:
                nested = figure.find("div/h6")
                if nested is not None:
                    caption_parent = figure.find("div")
                    caption_parent.remove(nested)
                    figure.append(nested)
                    caption = nested
            if caption is not None:
                caption.tag = "figcaption"


def positions(root: ET.Element, source_path: str) -> None:
    used = {element.get("id") for element in root.iter() if element.get("id")}

    def visit(node: ET.Element, parent: str) -> None:
        counts: Counter[str] = Counter()
        for element in node:
            counts[element.tag] += 1
            location = f"{parent}/{element.tag}[{counts[element.tag]}]"
            if element.tag in POSITION_BLOCKS:
                if not element.get("id"):
                    digest = sha256(f"{source_path}:{location}".encode()).hexdigest()[:16]
                    identifier = f"block-{digest}"
                    while identifier in used:
                        identifier += "-"
                    element.set("id", identifier)
                    used.add(identifier)
                element.set("data-anchor", "")
            elif element.get("id"):
                element.set("data-anchor", "")
            visit(element, location)

    visit(root, "")


class Localization:
    def __init__(self, source: BookSource, people: list[str]) -> None:
        self.source = source
        self.people = people
        self.units: list[dict] = []
        self.template: dict = {"units": [], "documents": {}, "bindings": {}}
        self.protected: Counter[str] = Counter()
        self.known: dict[tuple[str, str], int] = {}
        self.node_attributes: dict[tuple[ET.Element, str], int] = {}
        self.node_units: dict[ET.Element, int] = {}
        self.location = ""
        self.ids: Counter[str] = Counter()

    def add(self, identity: str, source: str, context: str, tokens: dict | None = None) -> int:
        self.ids[identity] += 1
        stable_id = identity if self.ids[identity] == 1 else f"{identity}-{self.ids[identity]}"
        index = len(self.units)
        self.units.append({"id": stable_id, "source": source, "context": context})
        self.template["units"].append({"tokens": tokens or {}})
        return index

    def token(self, index: int) -> str:
        return f"\ue000read-local-{index}\ue001"

    def bind(self, path: list[str | int], index: int) -> None:
        self.template["bindings"][json.dumps(path, separators=(",", ":"))] = index

    def named(self, value: str, section: str, context: str, identity: str, *, reuse: bool = True) -> int | None:
        if not VISIBLE_TEXT.search(value):
            self.protected["nonlinguistic metadata"] += bool(value)
            return None
        if reuse and (section, value) in self.known:
            return self.known[(section, value)]
        tokens: dict[str, str] = {}
        source = self.text(value, tokens)
        if not VISIBLE_TEXT.search(MARKER.sub("", source)):
            self.protected["nonlinguistic metadata"] += 1
            return None
        index = self.add(identity, source, context, tokens)
        if reuse:
            self.known[(section, value)] = index
        return index

    def marker(self, tokens: dict, kind: str, key: int, content: str) -> str:
        marker = f"[[{kind}{key}]]"
        tokens[marker] = content
        return marker

    def text(self, text: str, tokens: dict[str, str]) -> str:
        def freeze(match: re.Match) -> str:
            value = match.group()
            kept = value.rstrip(".,;:!?)]}")
            return self.marker(tokens, "X", len(tokens) + 1, f'<bdi dir="ltr">{escape(kept, quote=False)}</bdi>') + value[len(kept):]

        protected = "|".join(re.escape(name) for name in self.people if len(name.split()) >= 2)
        pattern = re.compile(f"{LITERAL.pattern}|{protected}", re.IGNORECASE) if protected else LITERAL
        return pattern.sub(freeze, text)

    def attrs(self, node: ET.Element) -> str:
        attributes = dict(node.attrib)
        identity = node.get("id", self.location)
        for name in ("alt", "title"):
            value = attributes.get(name)
            if not value:
                continue
            key = (node, name)
            index = self.node_attributes.get(key)
            if index is None:
                context = "image description" if name == "alt" else "tooltip"
                index = self.named(
                    value, self.location, f"{self.location}, {context}",
                    f"{self.location}:{identity}:{name}", reuse=False,
                )
                if index is None:
                    continue
                self.node_attributes[key] = index
            token = self.token(index)
            self.template["units"][index]["attribute"] = True
            attributes[name] = token
        return html_attributes(attributes)

    def inline(self, node: ET.Element, tokens: dict[str, str]) -> str:
        key = len(tokens) + 1
        body = plain(node)
        start = f"<{node.tag}{self.attrs(node)}>"
        if node.tag in VOID:
            return self.marker(tokens, "X", key, start)
        end = f"</{node.tag}>"
        reference_name = node.get("data-type") == "noteref" or (node.tag == "a" and bool(LITERAL.fullmatch(body)))
        frozen = node.tag in {"code", "kbd", "math", "samp"} or node.get("translate") == "no" or reference_name
        frozen = frozen or not body and all(child.tag not in VOID for child in node.iter())
        if frozen:
            if body and (node.tag in {"code", "kbd", "math", "samp"} or node.get("translate") == "no"):
                self.protected["inline code, math, or verbatim text"] += 1
            subtree = start + escape(node.text or "", quote=False)
            subtree += "".join(html_element(child) + escape(child.tail or "", quote=False) for child in node)
            return self.marker(tokens, "X", key, subtree + end)
        result = self.marker(tokens, "O", key, start) + self.text(node.text or "", tokens)
        for child in node:
            result += self.inline(child, tokens) + self.text(child.tail or "", tokens)
        return result + self.marker(tokens, "C", key, end)

    def segment(self, owner: ET.Element, text: str, children: list[ET.Element], ordinal: int) -> str:
        english = escape(text, quote=False) + "".join(html_element(child) + escape(child.tail or "", quote=False) for child in children)
        tokens: dict[str, str] = {}
        source = self.text(text, tokens)
        for child in children:
            source += self.inline(child, tokens) + self.text(child.tail or "", tokens)
        source = compact(source)
        leading = re.match(r"\s*", english).group()
        trailing = re.search(r"\s*$", english).group()
        if not VISIBLE_TEXT.search(MARKER.sub("", source)):
            if html_text(english):
                self.protected["nonlinguistic block"] += 1
            # An image-only block can still contain a localizable alt attribute.
            return leading + self.restore(source, tokens) + trailing if source else english
        identity = owner.get("id", owner.tag)
        index = self.add(f"{self.location}:{identity}:{ordinal}", source, f"{self.location}, {owner.tag}", tokens)
        visible = html_text(english)
        self.known.setdefault((self.location, visible), index)
        self.node_units.setdefault(owner, index)
        return leading + self.token(index) + trailing

    @staticmethod
    def restore(source: str, tokens: dict, *, technical_english: bool = False) -> str:
        if not technical_english:
            return MARKER.sub(lambda match: tokens.get(match.group(), match.group()), escape(source, quote=False))
        result = []
        cursor = 0
        for match in MARKER.finditer(source):
            result.append(isolate(source[cursor:match.start()]))
            result.append(tokens.get(match.group(), match.group()))
            cursor = match.end()
        result.append(isolate(source[cursor:]))
        return "".join(result)

    def document(self, root: ET.Element) -> str:
        start = f"<{root.tag}{self.attrs(root)}>"
        if root.tag in VOID:
            return start
        if root.tag in {"pre", "math"} or root.get("translate") == "no":
            if plain(root):
                self.protected["code, math, or verbatim block"] += 1
            return html_element(root)
        if root.get("data-type") == "footnotes" and any(plain(e) == "References" for e in root if e.tag in {"h5", "h6"}):
            parts = [escape(root.text or "", quote=False)]
            for child in root:
                if child.get("data-type") == "footnote":
                    self.protected["bibliographic reference"] += 1
                    child.set("lang", "en")
                    child.set("dir", "ltr")
                    parts.append(html_element(child))
                else:
                    parts.append(self.document(child))
                parts.append(escape(child.tail or "", quote=False))
            return start + "".join(parts) + f"</{root.tag}>"
        if "author" in root.get("class", "").split() and plain(root) in self.people:
            self.protected["author credit"] += 1
            return html_element(root)
        parts = []
        inline: list[ET.Element] = []
        pending = root.text or ""
        ordinal = 0
        for child in root:
            if child.tag in BLOCKS or any(descendant.tag in BLOCKS for descendant in child.iter()):
                if pending or inline:
                    ordinal += 1
                    parts.append(self.segment(root, pending, inline, ordinal))
                parts.append(self.document(child))
                inline = []
                pending = child.tail or ""
            else:
                inline.append(child)
        if pending or inline:
            parts.append(self.segment(root, pending, inline, ordinal + 1))
        return start + "".join(parts) + f"</{root.tag}>"


def toc_reference(source: BookSource, document: str, href: str, text: str, children: list[dict]) -> dict | None:
    link = source.link(document, href)
    if "data-chapter" not in link:
        source.issue(document, href, "table of contents destination could not be opened")
        return None
    node = {"label": {"en": text}, "sectionId": link["data-chapter"], "children": children}
    if link.get("data-fragment"):
        node["fragment"] = link["data-fragment"]
    return node


def extract_toc(source: BookSource, nav_path: str | None, ncx_path: str | None) -> tuple[list[dict], str]:
    if nav_path:
        nav_document = source.read_xml(nav_path)
        toc = next((node for node in nav_document.findall(".//{*}nav") if "toc" in (node.get(EPUB_TYPE) or node.get("data-type") or "").split()), None)
        if toc is None:
            toc = nav_document.find(".//{*}nav")

        def nav_items(group: ET.Element) -> list[dict]:
            results = []
            for item in group:
                if local(item.tag) != "li":
                    continue
                children = [entry for sub in item if local(sub.tag) in {"ol", "ul"} for entry in nav_items(sub)]
                anchor = item.find("{*}a")
                if anchor is not None and anchor.get("href"):
                    result = toc_reference(source, nav_path, anchor.get("href"), plain(anchor), children)
                    if result is not None:
                        results.append(result)
                        continue
                label = plain(item.find("{*}span"))
                if label:
                    results.append({"label": {"en": label}, "children": children})
                else:
                    results.extend(children)
            return results

        if toc is not None:
            entries = [entry for group in toc if local(group.tag) in {"ol", "ul"} for entry in nav_items(group)]
            if entries:
                return entries, "nav"
    if ncx_path:
        ncx = source.read_xml(ncx_path).find(".//{*}navMap")

        def ncx_items(group: ET.Element) -> list[dict]:
            results = []
            for item in group.findall("{*}navPoint"):
                children = ncx_items(item)
                label = plain(item.find("{*}navLabel/{*}text"))
                content = item.find("{*}content")
                if content is not None and content.get("src"):
                    entry = toc_reference(source, ncx_path, content.get("src"), label, children)
                    if entry is not None:
                        results.append(entry)
                        continue
                if label:
                    results.append({"label": {"en": label}, "children": children})
                else:
                    results.extend(children)
            return results

        if ncx is not None:
            return ncx_items(ncx), "ncx"
    return [], "reading-order"


def figure_entries(root: ET.Element, localization: Localization, reading_index: int) -> list[dict]:
    figures: list[dict] = []
    for element in root.iter("figure"):
        image = next((item for item in element.iter("img") if item.get("data-resource")), None)
        caption = element.find("figcaption")
        caption_text = plain(caption)
        if image is None or not caption_text or element.get("data-type") == "cover":
            continue
        match = NUMBERED_FIGURE.search(caption_text)
        identity = element.get("id")
        entry = {
            "id": identity,
            "src": image.get("data-resource"),
            "number": match.group(1) if match else str(len(figures) + 1),
            "caption": {"en": caption_text},
            "alt": {"en": image.get("alt", "")},
        }
        prefix = ["readingOrder", reading_index, "figures", len(figures)]
        caption_unit = localization.node_units.get(caption)
        if caption_unit is None:
            caption_unit = localization.named(caption_text, localization.location, "figure caption", f"{localization.location}:{identity}:caption")
        if caption_unit is not None:
            localization.bind(prefix + ["caption", "fa"], caption_unit)
        alt_unit = localization.node_attributes.get((image, "alt"))
        if alt_unit is not None:
            localization.bind(prefix + ["alt", "fa"], alt_unit)
        figures.append(entry)
    return figures


def prepare(epub: Path, book_id: str, work: Path, *, edition: str | None = None, content_version: str = "1", chapter_figures: bool = False) -> dict:
    epub = Path(epub)
    work = Path(work)
    if not APP_ID.fullmatch(book_id):
        raise ValueError("Book ID must use lowercase ASCII letters, numbers, and hyphens")
    (work / "sections" / "en").mkdir(parents=True, exist_ok=True)
    (work / "assets").mkdir(parents=True, exist_ok=True)
    with ZipFile(epub) as archive:
        source = BookSource(archive, book_id, work)
        descriptor = source.read_xml("META-INF/container.xml").find(".//{*}rootfile")
        if descriptor is None or not descriptor.get("full-path"):
            raise ValueError("EPUB has no package document")
        opf = descriptor.get("full-path")
        package = source.read_xml(opf)
        metadata = package.find("{*}metadata")
        spine = package.find("{*}spine")
        if metadata is None or spine is None:
            raise ValueError("EPUB has no metadata or reading order")
        title = plain(metadata.find("{*}title")) or book_id
        creators = [plain(node) for node in metadata.findall("{*}creator") if plain(node)]
        # This publisher stores both people in one creator field in this edition.
        authors = creators
        if creators == ["Martin Kleppmann and Chris Riccomini"]:
            authors = ["Martin Kleppmann", "Chris Riccomini"]
        items = {node.get("id"): node.attrib for node in package.findall("{*}manifest/{*}item")}
        cover_meta = next((node.get("content") for node in metadata.findall("{*}meta") if node.get("name") == "cover"), None)
        paths: dict[str, str] = {}
        nav_path = None
        ncx_path = None
        cover_href = None
        for key, item in items.items():
            href = item.get("href", "")
            resolved = internal_path(opf, href)
            if not resolved:
                continue
            paths[key] = resolved[0]
            properties = item.get("properties", "").split()
            if "nav" in properties:
                nav_path = resolved[0]
            if item.get("media-type") == "application/x-dtbncx+xml" and (not ncx_path or key == spine.get("toc")):
                ncx_path = resolved[0]
            if "cover-image" in properties or key == cover_meta and item.get("media-type", "").startswith("image/"):
                cover_href = href
        used: set[str] = set()
        roots: dict[str, ET.Element] = {}
        for entry in spine.findall("{*}itemref"):
            idref = entry.get("idref")
            if idref not in paths:
                raise ValueError(f"Spine item {idref!r} is absent from the manifest")
            path = paths[idref]
            if path in source.addresses:
                raise ValueError(f"Duplicate spine document {path!r}")
            document = source.read_xml(path)
            body = document.find(".//{*}body")
            if body is None:
                raise ValueError(f"Spine document {path!r} has no readable XHTML body")
            roots[path] = document
            source.documents[path] = body
            source.addresses[path] = document_id(path, used)
            source.targets[path] = {
                element.get("id") or element.get("name")
                for element in body.iter()
                if element.get("id") or local(element.tag) == "a" and element.get("name")
            }
        if not source.documents:
            raise ValueError("EPUB reading order is empty")
        for path, document in source.documents.items():
            for node in document.iter():
                if node.get("href"):
                    resolved = internal_path(path, node.get("href"))
                    if resolved and resolved[1]:
                        source.referenced.setdefault(resolved[0], set()).add(resolved[1])
        if nav_path:
            for node in source.read_xml(nav_path).findall(".//{*}a"):
                resolved = internal_path(nav_path, node.get("href", ""))
                if resolved and resolved[1]:
                    source.referenced.setdefault(resolved[0], set()).add(resolved[1])
        if ncx_path:
            for node in source.read_xml(ncx_path).findall(".//{*}content"):
                resolved = internal_path(ncx_path, node.get("src", ""))
                if resolved and resolved[1]:
                    source.referenced.setdefault(resolved[0], set()).add(resolved[1])

        if edition is None:
            edition = next(
                (plain(node) for body in source.documents.values() for node in body.iter() if "edition" in node.get("class", "").split() and plain(node)),
                None,
            )
        localization = Localization(source, authors + creators)
        manifest: dict = {
            "schemaVersion": 1,
            "id": book_id,
            "title": title,
            "authors": authors,
            "contentVersion": content_version,
            "languages": ["en"],
            "readingOrder": [],
            "toc": [],
            "features": ["chapter-figures"] if chapter_figures else [],
        }
        if edition:
            manifest["edition"] = edition
        if cover_href:
            cover = source.asset(opf, cover_href)
            if cover:
                manifest["cover"] = cover

        top_title = localization.named(title, "", "book title", "book:title")
        if top_title is not None:
            localization.bind(["titleFa"], top_title)
        source_rows = []
        for index, (path, body) in enumerate(source.documents.items()):
            section = source.addresses[path]
            localization.location = section
            safe = ET.Element("article")
            if body.get("id"):
                safe.set("id", body.get("id"))
            safe.text = body.text
            for child in body:
                source.sanitize(path, child, safe)
            normalize_figures(safe)
            positions(safe, path)
            english_rel = f"sections/en/{section}.html"
            (work / english_rel).write_text(html_element(safe), encoding="utf-8")
            localization.template["documents"][section] = localization.document(safe)
            heading = next((node for node in safe.iter("h1") if plain(node)), None)
            section_title = plain(heading) or plain(roots[path].find(".//{*}title")) or section
            if body.get("data-type") == "cover" or section == "cover":
                section_title = "Cover"
            row = {"id": section, "title": {"en": section_title}, "files": {"en": english_rel}}
            title_index = localization.node_units.get(heading)
            if title_index is None:
                title_index = localization.named(section_title, section, f"{section}, reading-order title", f"{section}:title")
            if title_index is not None:
                localization.bind(["readingOrder", index, "title", "fa"], title_index)
            is_chapter = any(
                "chapter" in (node.get("data-type") or node.get(EPUB_TYPE) or "").split()
                for node in (body, *body)
            )
            if chapter_figures and is_chapter:
                row["figures"] = figure_entries(safe, localization, index)
            manifest["readingOrder"].append(row)
            source_rows.append({
                "path": path,
                "sectionId": section,
                "originalAnchorCount": len(source.targets[path]),
                "retainedTargetCount": len({e.get("id") for e in safe.iter()} & source.referenced.get(path, set())),
                "figures": [{"id": f["id"], "number": f["number"], "caption": f["caption"]["en"]} for f in row.get("figures", [])],
            })

        toc, navigation_source = extract_toc(source, nav_path, ncx_path)
        if not toc:
            toc = [{"label": row["title"], "sectionId": row["id"], "children": []} for row in manifest["readingOrder"]]
        manifest["toc"] = toc

        def localize_toc(items: list[dict], prefix: list[str | int]) -> int:
            count = len(items)
            for i, item in enumerate(items):
                location = item.get("sectionId", "")
                label = item["label"]["en"]
                path = prefix + [i]
                suffix = "-".join(str(part) for part in path if isinstance(part, int))
                index = localization.named(label, location, f"{location or 'table of contents'}, navigation title", f"toc:{suffix}")
                if index is not None:
                    localization.bind(path + ["label", "fa"], index)
                count += localize_toc(item["children"], path + ["children"])
            return count

        count = localize_toc(toc, ["toc"])
        source_digest = sha256()
        with epub.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                source_digest.update(chunk)
        report = {
            "epubVersion": package.get("version"),
            "sourceSha256": source_digest.hexdigest(),
            "sourceLanguage": plain(metadata.find("{*}language")),
            "spine": source_rows,
            "tocSource": navigation_source,
            "hasNav": bool(nav_path),
            "hasNcx": bool(ncx_path),
            "tocCount": count,
            "internalLinkCount": len(source.links),
            "protected": dict(localization.protected),
            "translatableUnits": len(localization.units),
            "issues": source.issues,
        }
        write_json(work / "manifest.en.json", manifest)
        write_json(work / "manifest.json", manifest)
        write_json(work / "units.json", localization.units)
        write_json(work / "translation-template.json", localization.template)
        write_json(work / "prepare-report.json", report)
        return report


def check_translation(source: str, translated: str) -> str | None:
    if not isinstance(translated, str) or not translated.strip():
        return "No translation supplied"
    if TEMPLATE_TOKEN.search(translated):
        return "Reserved token in translation"
    matches = list(MARKER.finditer(translated))
    if Counter(match.group() for match in matches) != Counter(match.group() for match in MARKER.finditer(source)):
        return "Translation must preserve every inline marker exactly once"
    stack: list[str] = []
    for marker in matches:
        kind, identifier = marker.groups()
        if kind == "O":
            stack.append(identifier)
        elif kind == "C" and (not stack or stack.pop() != identifier):
            return "Inline markers overlap"
    if stack:
        return "Unclosed inline marker"
    return None


def render_translation(work: Path, translations: dict[str, str], include_partial: bool = False) -> dict:
    work = Path(work)
    manifest = read_json(work / "manifest.en.json")
    units = read_json(work / "units.json")
    template = read_json(work / "translation-template.json")
    report = read_json(work / "prepare-report.json")
    values: list[str] = []
    fallback: set[int] = set()
    invalid: dict[str, str] = {}
    missing: list[str] = []
    for unit in units:
        key = unit["id"]
        value = translations.get(key)
        if value is None:
            missing.append(key)
            fallback.add(len(values))
            value = unit["source"]
        else:
            result = check_translation(unit["source"], value)
            if result:
                invalid[key] = result
                fallback.add(len(values))
                value = unit["source"]
        values.append(value)
    total = len(units)
    accepted = total - len(missing) - len(invalid)
    complete = not missing and not invalid
    coverage = {
        "translatable": total,
        "translated": accepted,
        "preserved": sum(report["protected"].values()),
        "preservedByReason": report["protected"],
        "missing": len(missing),
        "invalid": len(invalid),
        "missingIds": missing,
        "invalidIds": invalid,
        "status": "complete" if complete else "partial" if accepted else "untranslated",
    }
    write_json(work / "translation-report.json", coverage)
    if not (complete or include_partial and accepted):
        write_json(work / "manifest.json", manifest)
        return coverage

    def unit_html(index: int) -> str:
        record = template["units"][index]
        if record.get("attribute"):
            return escape(unit_text(index), quote=True)
        content = Localization.restore(values[index], record["tokens"], technical_english=index not in fallback)
        if index in fallback:
            return f'<span lang="en" dir="ltr" data-type="translation-fallback">{content}</span>'
        return content

    def unit_text(index: int) -> str:
        record = template["units"][index]
        return html_text(Localization.restore(values[index], record["tokens"]))

    def replace(match: re.Match) -> str:
        return unit_html(int(match.group(1)))

    manifest["languages"].append("fa")
    manifest["translationStatus"] = "complete" if complete else "partial"
    manifest["translationCoverage"] = {"translated": accepted, "total": total}
    (work / "sections" / "fa").mkdir(parents=True, exist_ok=True)
    for row in manifest["readingOrder"]:
        section_id = row["id"]
        html = template["documents"][section_id]
        html = TEMPLATE_TOKEN.sub(replace, html)
        html = TEMPLATE_TOKEN.sub(replace, html)
        if TEMPLATE_TOKEN.search(html):
            raise ValueError(f"Unresolved localization token in section {section_id}")
        path = f"sections/fa/{section_id}.html"
        (work / path).write_text(html, encoding="utf-8")
        row["files"]["fa"] = path

    for key, unit_index in template["bindings"].items():
        path = json.loads(key)
        parent = manifest
        for prop in path[:-1]:
            parent = parent[prop]
        parent[path[-1]] = unit_text(unit_index)

    def fill(localized: dict) -> None:
        localized.setdefault("fa", localized["en"])

    def fill_toc(items: list[dict]) -> None:
        for item in items:
            fill(item["label"])
            fill_toc(item["children"])

    for row in manifest["readingOrder"]:
        fill(row["title"])
        for figure in row.get("figures", []):
            fill(figure["caption"])
            fill(figure["alt"])
    fill_toc(manifest["toc"])
    write_json(work / "manifest.json", manifest)
    return coverage
