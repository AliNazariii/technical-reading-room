import type { Figure, Localized, Manifest, Section, TocItem } from './types';
import { imageType, safePath } from './zip';

type JsonObject = Record<string, unknown>;

function requireValue(condition: unknown): asserts condition {
  if (!condition) throw new Error('فهرست بسته نامعتبر است یا فایل موردنیاز را ندارد.');
}

function object(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(nonempty);
}

function identifier(value: unknown): value is string {
  return nonempty(value) && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
}

export function validateManifest(raw: unknown, entries?: ReadonlyMap<string, unknown>): Manifest {
  requireValue(object(raw) && raw.schemaVersion === 1 && identifier(raw.id) &&
    nonempty(raw.title) && (raw.titleFa === undefined || nonempty(raw.titleFa)) &&
    (raw.edition === undefined || nonempty(raw.edition)) && strings(raw.authors) &&
    nonempty(raw.contentVersion) && strings(raw.features) && Array.isArray(raw.languages) &&
    raw.languages.length <= 2 && new Set(raw.languages).size === raw.languages.length &&
    raw.languages.includes('en') && raw.languages.every(language => language === 'en' || language === 'fa') &&
    Array.isArray(raw.readingOrder) && raw.readingOrder.length > 0 && Array.isArray(raw.toc));

  const fa = raw.languages.includes('fa');
  const localized = (value: unknown): value is Localized => object(value) &&
    typeof value.en === 'string' && (fa ? typeof value.fa === 'string' : value.fa === undefined || typeof value.fa === 'string');
  const path = (value: unknown): value is string => nonempty(value) && safePath(value) && (!entries || entries.has(value));
  const image = (value: unknown): value is string => path(value) && Boolean(imageType(value));
  requireValue((raw.cover === undefined || image(raw.cover)) &&
    (raw.translationStatus === undefined || raw.translationStatus === 'partial' || raw.translationStatus === 'complete'));
  const sectionIds = new Set<string>();
  const readingOrder: Section[] = raw.readingOrder.map(section => {
    requireValue(object(section) && identifier(section.id) && !sectionIds.has(section.id) &&
      localized(section.title) && nonempty(section.title.en) && localized(section.files) &&
      path(section.files.en) && (!fa || path(section.files.fa)) &&
      (section.figures === undefined || Array.isArray(section.figures)));
    sectionIds.add(section.id);
    const figureIds = new Set<string>();
    const figures: Figure[] | undefined = section.figures?.map(figure => {
      requireValue(object(figure) && identifier(figure.id) && !figureIds.has(figure.id) && image(figure.src) &&
        (nonempty(figure.number) || typeof figure.number === 'number') &&
        localized(figure.caption) && localized(figure.alt));
      figureIds.add(figure.id);
      return { id: figure.id, src: figure.src, number: String(figure.number), caption: figure.caption, alt: figure.alt };
    });
    return { id: section.id, title: section.title, files: section.files, figures };
  });
  function tocItem(item: unknown, depth: number): TocItem {
    requireValue(depth < 32 && object(item) && localized(item.label) && nonempty(item.label.en) &&
      (item.sectionId === undefined || (identifier(item.sectionId) && sectionIds.has(item.sectionId))) &&
      (item.fragment === undefined || (item.sectionId !== undefined && identifier(item.fragment))) &&
      Array.isArray(item.children) && (item.sectionId !== undefined || item.children.length > 0));
    return { label: item.label, sectionId: item.sectionId, fragment: item.fragment,
      children: item.children.map(child => tocItem(child, depth + 1)) };
  }
  return {
    schemaVersion: 1, id: raw.id, title: raw.title, titleFa: raw.titleFa, edition: raw.edition,
    authors: raw.authors, contentVersion: raw.contentVersion, features: raw.features,
    languages: fa ? ['en', 'fa'] : ['en'], cover: raw.cover, translationStatus: raw.translationStatus, readingOrder,
    toc: raw.toc.map(item => tocItem(item, 0)),
  };
}
