export type Language = 'en' | 'fa';
export type Localized = { en: string; fa?: string };

export interface Figure {
  id: string;
  src: string;
  number: string;
  caption: Localized;
  alt: Localized;
}

export interface Section {
  id: string;
  title: Localized;
  files: Localized;
  figures?: Figure[];
}

export interface TocItem {
  label: Localized;
  sectionId?: string;
  fragment?: string;
  children: TocItem[];
}

export interface Manifest {
  schemaVersion: 1;
  id: string;
  title: string;
  titleFa?: string;
  edition?: string;
  authors: string[];
  contentVersion: string;
  languages: Language[];
  cover?: string;
  translationStatus?: 'partial' | 'complete';
  readingOrder: Section[];
  toc: TocItem[];
  features: string[];
}

export interface Position {
  bookId: string;
  section: string;
  anchor?: string;
  preferredLanguage?: Language;
  updatedAt: number;
}

export interface Book {
  manifest: Manifest;
  cover?: Blob;
}

export function localized(value: Localized, language: Language): string {
  return value[language] ?? value.en;
}

export type BookOverview = Pick<Manifest, 'id' | 'contentVersion' | 'title' | 'titleFa' | 'edition' | 'authors'> & {
  readingOrder: Pick<Section, 'id' | 'title'>[];
};

export type Route =
  | { view: 'library' }
  | { view: 'read'; bookId: string; section?: string; anchor?: string };

export function readerLink(bookId: string, section?: string, anchor?: string): string {
  return '#/read/' + [bookId, section, anchor].filter(Boolean).map(value => encodeURIComponent(value!)).join('/');
}

export function parseRoute(hash = location.hash): Route {
  const [view, ...parts] = hash.replace(/^#\/?/, '').split('/');
  try {
    if (view === 'install' && parts[0]) return { view: 'read', bookId: decodeURIComponent(parts[0]) };
    const [bookId, section, anchor] = parts.map(decodeURIComponent);
    if ((view === 'read' || view === 'figures' || view === 'chapter-figures') && bookId) return { view: 'read', bookId, section, anchor };
  } catch {
    return { view: 'library' };
  }
  return { view: 'library' };
}
