import { readingRuns } from './bidi';
import { readerLink } from './types';
import type { Language } from './types';
import { readBookResource } from './book-content';
import type { BookContent } from './book-content';
import { imageType, safePath } from './zip';

const textTags = new Set(
  ('a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd details dfn div dl dt em ' +
   'figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img kbd li main mark nav ol p pre q rp rt ruby s samp ' +
   'section small span strong sub summary sup table tbody td th thead tfoot time tr u ul var wbr').split(' ')
);
const blockedTags = new Set(
  'audio base button embed form frame frameset iframe input link meta noscript object script select source style template textarea video'.split(' ')
);
const mathNamespace = 'http://www.w3.org/1998/Math/MathML';
const mathTags = new Set(
  ('math maction menclose merror mfenced mfrac mi mmultiscripts mn mo mover mpadded mphantom mprescripts ' +
    'mroot mrow ms mspace msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics annotation').split(' ')
);
const svgNamespace = 'http://www.w3.org/2000/svg';
const svgTags = new Set(
  ('svg a circle clipPath defs desc ellipse feBlend feColorMatrix feComponentTransfer feComposite feFlood ' +
   'feGaussianBlur feMerge feMergeNode feOffset filter g image line linearGradient marker mask path pattern ' +
   'polygon polyline radialGradient rect stop style switch symbol text textPath title tspan use').split(' ')
);
const textBlocks = new Set('address blockquote caption dd dt figcaption h1 h2 h3 h4 h5 h6 li p td th'.split(' '));
const chapterAttrs = new Set(
  'abbr alt aria-describedby aria-hidden aria-label class colspan data-anchor data-type dir height id lang role rowspan scope start title value width'.split(' ')
);
const mathAttrs = new Set(
  ('accent accentunder align columnalign columnlines columnspacing columnspan depth dir display encoding fence form ' +
    'height largeop lspace mathbackground mathcolor mathsize mathvariant maxsize minsize movablelimits notation ' +
    'rowalign rowlines rowspacing rowspan rspace scriptlevel separator stretchy symmetric width').split(' ')
);
const svgAttrs = new Set(
  ('class id xmlns viewBox preserveAspectRatio width height x y x1 x2 y1 y2 cx cy r rx ry d points transform ' +
   'clip-path clip-rule fill fill-opacity fill-rule stroke stroke-width stroke-dasharray stroke-dashoffset ' +
   'stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity opacity offset stop-color stop-opacity ' +
   'gradientTransform gradientUnits fx fy spreadMethod marker-start marker-mid marker-end markerWidth markerHeight ' +
   'markerUnits refX refY orient filter filterUnits primitiveUnits in in2 result stdDeviation dx dy mode type values ' +
   'text-anchor dominant-baseline alignment-baseline font-family font-size font-style font-weight mask ' +
   'maskUnits patternTransform patternUnits patternContentUnits textLength lengthAdjust role aria-label').split(' ')
);
const localReference = /^#[a-z0-9_.:-]+$/i;
const localPaint = /^url\(\s*#[a-z0-9_.:-]+\s*\)$/i;

function safeSvg(source: string): Blob {
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
  if (parsed.documentElement.namespaceURI !== svgNamespace || parsed.documentElement.localName !== 'svg' ||
      parsed.querySelector('parsererror')) throw new Error('تصویر SVG خوانده نشد.');
  const clean = document.implementation.createDocument(svgNamespace, 'svg');
  function copy(source: Element, target: Element) {
    for (const attribute of source.attributes) {
      if (attribute.localName === 'href' && localReference.test(attribute.value)) {
        target.setAttribute('href', attribute.value);
      } else if (attribute.namespaceURI === null && svgAttrs.has(attribute.name) &&
        (!/url\s*\(/i.test(attribute.value) || localPaint.test(attribute.value))) {
        target.setAttribute(attribute.name, attribute.value);
      }
    }
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) target.append(clean.createTextNode(child.textContent ?? ''));
      if (child instanceof Element && child.namespaceURI === svgNamespace && svgTags.has(child.localName) &&
          child.localName !== 'a' && child.localName !== 'style') {
        const element = clean.createElementNS(svgNamespace, child.localName);
        copy(child, element);
        target.append(element);
      }
    }
  }
  copy(parsed.documentElement, clean.documentElement);
  return new Blob([new XMLSerializer().serializeToString(clean)], { type: 'image/svg+xml' });
}

export async function imageObjectUrl(blob: Blob): Promise<string> {
  return URL.createObjectURL(blob.type === 'image/svg+xml' ? safeSvg(await blob.text()) : blob);
}

export async function loadImage(archive: BookContent, path: string, signal?: AbortSignal): Promise<string> {
  const type = imageType(path);
  if (!safePath(path) || !type) throw new Error('قالب تصویر پشتیبانی نمی‌شود.');
  return imageObjectUrl(await readBookResource(archive, path, type, signal));
}

function setLink(element: Element, source: Element, bookId: string, sectionId: string,
  sectionIds: Set<string>): void {
  const chapter = source.getAttribute('data-chapter');
  const fragment = source.getAttribute('data-fragment');
  const href = source.getAttribute('href')?.trim();
  if (chapter && sectionIds.has(chapter)) {
    element.setAttribute('href', readerLink(bookId, chapter, fragment ?? undefined));
  } else if (href?.startsWith('#') && !href.startsWith('#/')) {
    try {
      element.setAttribute('href', readerLink(bookId, sectionId, decodeURIComponent(href.slice(1))));
    } catch { /* Keep the label if the source escape is malformed. */ }
  } else if (href) {
    try {
      const destination = new URL(href);
      if (['https:', 'http:', 'mailto:'].includes(destination.protocol)) {
        element.setAttribute('href', destination.href);
        if (destination.protocol !== 'mailto:') element.setAttribute('target', '_blank');
        element.setAttribute('rel', 'noopener noreferrer');
      }
    } catch { /* Keep the label if there is no safe destination. */ }
  }
}

export function safeChapter(html: string, bookId: string, sectionId: string,
  sectionIds: Set<string>, language: Language): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = html;
  const result = document.createDocumentFragment();
  function copy(source: Node, target: Node) {
    if (source.nodeType === Node.TEXT_NODE) {
      const value = source.textContent ?? '';
      const isolated = source.parentElement?.closest('bdi, bdo, code, kbd, pre, samp, var, math, [dir=ltr], [lang=en]');
      if (language !== 'fa' || isolated) {
        target.appendChild(document.createTextNode(value));
      } else {
        for (const run of readingRuns(value)) {
          if (run.ltr) {
            const isolate = document.createElement('bdi');
            isolate.dir = 'ltr';
            isolate.textContent = run.text;
            target.appendChild(isolate);
          } else {
            target.appendChild(document.createTextNode(run.text));
          }
        }
      }
      return;
    }
    if (!(source instanceof Element)) return;
    const tag = source.localName;
    if (blockedTags.has(tag) || source.namespaceURI === svgNamespace) return;
    const math = source.namespaceURI === mathNamespace;
    const allowed = math ? mathTags.has(tag) : textTags.has(tag);
    if (!allowed) {
      for (const child of source.childNodes) copy(child, target);
      return;
    }
    const element = math ? document.createElementNS(mathNamespace, tag) : document.createElement(tag);
    for (const attribute of source.attributes) {
      if ((!chapterAttrs.has(attribute.name) && !(math && mathAttrs.has(attribute.name))) ||
          attribute.value.length > 8192) continue;
      if (!math && (attribute.name === 'width' || attribute.name === 'height') &&
          !/^\d{1,6}$/.test(attribute.value)) continue;
      if (attribute.name === 'dir' && !['auto', 'ltr', 'rtl'].includes(attribute.value)) continue;
      if (attribute.name === 'class') {
        element.setAttribute('class', attribute.value.split(/\s+/)
          .filter(name => /^[a-z0-9_-]{1,120}$/i.test(name)).map(name => 'epub-' + name).join(' '));
      } else {
        element.setAttribute(attribute.name, attribute.value);
      }
    }
    if (language === 'fa' && textBlocks.has(tag) && source.firstElementChild?.matches('[data-type=translation-fallback]') &&
      source.childNodes.length > 0 && Array.from(source.childNodes).every(child =>
        child === source.firstElementChild || (child.nodeType === Node.TEXT_NODE && !child.textContent?.trim()))) {
      element.setAttribute('lang', 'en');
      element.setAttribute('dir', 'ltr');
    }
    if (tag === 'a') setLink(element, source, bookId, sectionId, sectionIds);
    if (tag === 'img') {
      const path = source.getAttribute('data-resource');
      if (path && safePath(path) && imageType(path)) {
        element.setAttribute('data-resource', path);
        element.setAttribute('decoding', 'async');
        if (!source.closest('a[href]')) {
          element.setAttribute('data-zoom', '');
          element.setAttribute('tabindex', '0');
          element.setAttribute('role', 'button');
        }
      }
    }
    for (const child of source.childNodes) copy(child, element);
    if (tag === 'table' || tag === 'pre') {
      const wrapper = document.createElement('div');
      wrapper.className = 'content-overflow';
      wrapper.tabIndex = 0;
      if (tag === 'pre') wrapper.setAttribute('dir', 'ltr');
      wrapper.append(element);
      target.appendChild(wrapper);
    } else {
      target.appendChild(element);
    }
  }
  for (const child of template.content.childNodes) copy(child, result);
  return result;
}

export function observeChapterImages(content: Element, archive: BookContent): () => void {
  const controller = new AbortController();
  const urls = new Set<string>();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting || !(entry.target instanceof HTMLImageElement)) continue;
      observer.unobserve(entry.target);
      const image = entry.target;
      void loadImage(archive, image.dataset.resource ?? '', controller.signal).then(url => {
        if (controller.signal.aborted) {
          URL.revokeObjectURL(url);
          return;
        }
        image.src = url;
        urls.add(url);
      }).catch(() => { if (!controller.signal.aborted) image.dataset.unavailable = ''; });
    }
  }, { rootMargin: '650px 0px' });
  for (const image of content.querySelectorAll('img[data-resource]')) observer.observe(image);
  return () => {
    controller.abort();
    observer.disconnect();
    for (const url of urls) URL.revokeObjectURL(url);
  };
}
