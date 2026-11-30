import { fetchPublishedFile } from './book-content';
import type { PublishedBookContent } from './book-content';
import { validateManifest } from './manifest';
import type { BookOverview, Localized, Manifest } from './types';
import { imageType, safePath } from './zip';

export interface PublicBook {
  overview: BookOverview;
  archive: PublishedBookContent;
  coverPath?: string;
}

const bookId = /^[a-z0-9][a-z0-9-]{0,79}$/;
const versionId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function label(value: unknown): value is Localized {
  return record(value) && text(value.en) && (value.fa === undefined || text(value.fa));
}

function parseBook(value: unknown, booksBase: URL): PublicBook {
  if (!record(value) || !text(value.id) || !bookId.test(value.id) ||
      !text(value.contentVersion) || !versionId.test(value.contentVersion) ||
      !text(value.title) || (value.titleFa !== undefined && !text(value.titleFa)) ||
      (value.edition !== undefined && !text(value.edition)) ||
      !Array.isArray(value.authors) || !value.authors.every(text) ||
      !Array.isArray(value.readingOrder) || !value.readingOrder.length ||
      (value.cover !== undefined && (!text(value.cover) || !safePath(value.cover) || !imageType(value.cover)))) {
    throw new Error('Invalid public book catalog.');
  }
  const readingOrder = value.readingOrder.map(section => {
    if (!record(section) || !text(section.id) || !label(section.title)) throw new Error('Invalid section in public catalog.');
    return { id: section.id, title: section.title };
  });
  return {
    overview: {
      id: value.id, contentVersion: value.contentVersion, title: value.title, titleFa: value.titleFa,
      edition: value.edition, authors: value.authors, readingOrder,
    },
    archive: { kind: 'published', base: new URL(`${value.id}/${value.contentVersion}/`, booksBase) },
    coverPath: value.cover,
  };
}

export async function loadPublicLibrary(signal: AbortSignal): Promise<PublicBook[]> {
  const booksBase = new URL('books/', new URL(import.meta.env.BASE_URL, location.href));
  const response = await fetchPublishedFile(new URL('catalog.json', booksBase), { refresh: true, signal });
  if (response.status === 404) return [];
  if (!response.ok || !response.headers.get('content-type')?.includes('json')) return [];
  const catalog: unknown = await response.json();
  if (!record(catalog) || catalog.schemaVersion !== 1 || !Array.isArray(catalog.books)) {
    throw new Error('Invalid public book catalog.');
  }
  return catalog.books.map(book => parseBook(book, booksBase));
}

export async function loadPublicManifest(book: PublicBook, signal: AbortSignal): Promise<Manifest> {
  const response = await fetchPublishedFile(new URL('manifest.json', book.archive.base), { signal });
  if (!response.ok) throw new Error('Published manifest unavailable.');
  const manifest = validateManifest(await response.json());
  if (manifest.id !== book.overview.id || manifest.contentVersion !== book.overview.contentVersion) {
    throw new Error('Published book does not match the catalog.');
  }
  return manifest;
}
