import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { BookContent } from './book-content';
import { Icon } from './icons';
import type { ImportMessage } from './import-worker';
import { CoverImage } from './media';
import { Reader } from './reader';
import { loadPublicLibrary, loadPublicManifest } from './public-library';
import type { PublicBook } from './public-library';
import { getArchive, getShelf, saveImportedBook, savePosition } from './storage';
import { ThemeToggle } from './theme-toggle';
import { localized, parseRoute, readerLink } from './types';
import type { Book, BookOverview, Manifest, Position } from './types';

const brand = 'Technical Reading Room';

function address(fromHistory = false) {
  let hash = location.hash;
  const route = parseRoute(hash);
  if (/^#\/(?:install|figures|chapter-figures)\//.test(hash)) {
    hash = route.view === 'read' ? readerLink(route.bookId, route.section, route.anchor) : '#/';
    history.replaceState(null, '', hash);
  }
  const historyAnchor = fromHistory && history.state?.readingHash === hash &&
    typeof history.state?.readingAnchor === 'string' ? history.state.readingAnchor as string : undefined;
  return { route, hash, historyAnchor };
}

function SiteHeader({ children }: { children?: ReactNode }) {
  return <header className="site-header">
    <div className="site-header-inner">
      <a className="brand" href="#/" lang="en" aria-label={brand}>
        <span className="brand-mark"><Icon name="book" size={22} /></span>
        <span dir="ltr">{brand}</span>
      </a>
      <div className="site-header-actions">
        {children}
        <ThemeToggle language="fa" />
      </div>
    </div>
  </header>;
}

function BooksIllustration() {
  return <div className="shelf-art" aria-hidden="true">
    <div className="art-frame frame-one" />
    <div className="art-frame frame-two" />
    <div className="art-book art-book-back"><i /><i /></div>
    <div className="art-book art-book-middle"><i /><i /></div>
    <div className="art-book art-book-front"><i /><i /><Icon name="book" size={46} /></div>
    <div className="art-dot" /><div className="art-star">✦</div><div className="art-spark">+</div>
  </div>;
}

type ShelfBook = { overview: BookOverview; cover?: Blob; publicBook?: PublicBook };

function LibraryBook({ book, position }: { book: ShelfBook; position?: Position }) {
  const { overview: manifest, cover, publicBook } = book;
  const section = manifest.readingOrder.find(item => item.id === position?.section);
  const language = position?.preferredLanguage ?? 'fa';
  const displayTitle = manifest.titleFa ?? manifest.title;
  return <article className="shelf-card" data-testid="book-card" data-book-id={manifest.id}>
    <div className="cover-shell">
      <div className="cover-fallback" aria-hidden="true">
        <Icon name="book" size={23} />
        <span dir="auto">{displayTitle}</span>
        {!!manifest.authors.length && <small dir="auto">{manifest.authors.join(' · ')}</small>}
      </div>
      {(cover || publicBook?.coverPath) &&
        <CoverImage blob={cover} archive={publicBook?.archive} path={publicBook?.coverPath} />}
    </div>
    <div className="shelf-card-content">
      {manifest.edition && <p className="book-edition" dir="auto">{manifest.edition}</p>}
      <h2 dir="auto">{displayTitle}</h2>
      {!!manifest.authors.length && <p dir="auto" className="book-authors">{manifest.authors.join(' · ')}</p>}
      <div className="book-progress">
        <span>{section ? 'آخرین بخش' : 'آغاز مطالعه'}</span>
        <bdi>{section ? localized(section.title, language) : localized(manifest.readingOrder[0].title, language)}</bdi>
      </div>
      <a href={readerLink(manifest.id, section?.id, section ? position?.anchor : undefined)} className="button secondary">
        {section ? 'ادامهٔ مطالعه' : 'شروع مطالعه'}<Icon name="left" size={17} />
      </a>
    </div>
  </article>;
}

function SiteFooter() {
  return <footer className="site-footer">
    <span><Icon name="book" size={17} /><span lang="en" dir="ltr">{brand}</span></span>
    <p>محل مطالعه و فصل‌هایی که باز کرده‌اید در این مرورگر ذخیره می‌شوند.</p>
  </footer>;
}

function Library({ books, positions, busy, add, notice }: {
  books: ShelfBook[] | undefined; positions: Map<string, Position>; busy: boolean;
  add: () => void; notice: ReactNode;
}) {
  const count = books?.length ?? 0;
  const countLabel = new Intl.NumberFormat('fa-IR').format(count) + ' کتاب';
  return <div className="library-page" lang="fa" dir="rtl">
    <SiteHeader>
      {!!count && !books?.some(book => book.publicBook) && <button type="button" onClick={add} disabled={busy} className="button primary">
        <Icon name="plus" size={19} /> افزودن کتاب
      </button>}
    </SiteHeader>
    <main className="library-main">
      <div className="library-intro">
        <h1>کتابخانهٔ من</h1>
        <p>مطالعهٔ کتاب‌های فنی را از همان‌جا که مانده‌اید ادامه دهید.</p>
      </div>
      {notice}
      {books === undefined && <p className="library-loading" role="status">در حال باز کردن کتابخانه…</p>}
      {books?.length === 0 && <section className="empty-shelf" aria-labelledby="empty-title">
        <div className="empty-content">
          <div className="empty-icon"><Icon name="book" size={24} /></div>
          <h2 id="empty-title">اولین کتاب را اضافه کنید</h2>
          <p>بستهٔ ZIP کتاب را از دستگاه خود انتخاب کنید تا اینجا برای مطالعه، حتی آفلاین، در دسترس باشد.</p>
          <button className="button primary" type="button" onClick={add} disabled={busy}>
            <Icon name="plus" size={19} /> افزودن کتاب
          </button>
        </div>
        <BooksIllustration />
      </section>}
      {!!count && <section aria-label="کتاب‌های من">
        <div className="shelf-heading"><h2>روی قفسه</h2><span>{countLabel}</span></div>
        <div className="shelf-grid">
          {books?.map(book => <LibraryBook key={book.overview.id} book={book}
            position={positions.get(book.overview.id)} />)}
        </div>
      </section>}
    </main>
    <SiteFooter />
  </div>;
}

export function App() {
  const [navigation, setNavigation] = useState(() => address());
  const [books, setBooks] = useState<Book[]>();
  const [publicBooks, setPublicBooks] = useState<PublicBook[]>();
  const [positions, setPositions] = useState<Map<string, Position>>(() => new Map());
  const [loaded, setLoaded] = useState<{ key: string; archive?: BookContent; manifest?: Manifest }>();
  const [readerRetry, setReaderRetry] = useState(0);
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const worker = useRef<Worker | undefined>(undefined);
  const importing = useRef(false);
  const { route, hash, historyAnchor } = navigation;
  const id = route.view === 'read' ? route.bookId : undefined;
  const published = publicBooks?.find(item => item.overview.id === id);
  const imported = !published ? books?.find(item => item.manifest.id === id) : undefined;
  const overview = published?.overview ?? imported?.manifest;
  const ready = books !== undefined && publicBooks !== undefined;
  const archiveKey = ready && overview
    ? [published ? 'public' : 'local', overview.id, overview.contentVersion].join('\0') : undefined;
  const current = archiveKey === loaded?.key ? loaded : undefined;

  const refreshShelf = useCallback(async () => {
    const shelf = await getShelf();
    setBooks(shelf.books);
    setPositions(previous => {
      const current = new Map(shelf.positions.map(position => [position.bookId, position]));
      for (const [id, position] of previous) {
        if ((current.get(id)?.updatedAt ?? 0) < position.updatedAt) current.set(id, position);
      }
      return current;
    });
  }, []);

  useEffect(() => {
    void refreshShelf().catch(() => {
      setBooks([]);
      setError('فضای ذخیره‌سازی مرورگر در دسترس نیست.');
    });
    const controller = new AbortController();
    void loadPublicLibrary(controller.signal).then(result => {
      if (!controller.signal.aborted) setPublicBooks(result);
    }).catch(() => {
      if (!controller.signal.aborted) setPublicBooks([]);
    });
    return () => controller.abort();
  }, [refreshShelf]);

  useEffect(() => {
    history.scrollRestoration = 'manual';
    const change = () => setNavigation(address(true));
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);

  useEffect(() => {
    document.title = overview ? overview.title + ' · ' + brand : brand;
    if (route.view === 'library') window.scrollTo(0, 0);
  }, [overview, route.view]);

  useEffect(() => {
    if (!archiveKey) return;
    const controller = new AbortController();
    const load = async () => {
      if (published) {
        const manifest = await loadPublicManifest(published, controller.signal);
        return { manifest, archive: published.archive };
      }
      if (imported) {
        const archive = await getArchive(imported.manifest.id);
        return { manifest: imported.manifest, archive };
      }
    };
    void load().then(result => {
      if (!controller.signal.aborted) setLoaded({ key: archiveKey, ...result });
    }).catch(() => {
      if (!controller.signal.aborted) setLoaded({ key: archiveKey });
    });
    return () => controller.abort();
  }, [archiveKey, imported, published, readerRetry]);

  const record = useCallback((position: Position) => {
    setPositions(previous => new Map(previous).set(position.bookId, position));
    void savePosition(position).catch(() => {});
  }, []);

  function showUpload() {
    input.current?.showPicker ? input.current.showPicker() : input.current?.click();
  }

  function importBook(file: File) {
    if (importing.current) return;
    const job = new Worker(new URL('./import-worker.ts', import.meta.url), { type: 'module' });
    importing.current = true;
    setError(undefined);
    setProgress(0);
    worker.current = job;
    const release = () => {
      if (worker.current !== job) return;
      job.terminate();
      worker.current = undefined;
      importing.current = false;
      setProgress(undefined);
    };
    job.onerror = () => {
      if (worker.current !== job) return;
      setError('بستهٔ کتاب باز نشد. دوباره تلاش کنید.');
      release();
    };
    job.onmessage = async (event: MessageEvent<ImportMessage>) => {
      if (worker.current !== job) return;
      const result = event.data;
      if (result.type === 'progress') {
        setProgress(result.fraction);
      } else if (result.type === 'error') {
        setError(result.message);
        release();
      } else {
        setProgress(0.98);
        try {
          await saveImportedBook({ manifest: result.manifest, cover: result.cover }, result.archive);
          await refreshShelf();
          void navigator.storage?.persist?.().catch(() => {});
        } catch (failure) {
          setError(failure instanceof DOMException && failure.name === 'QuotaExceededError'
            ? 'فضای ذخیره‌سازی مرورگر کافی نیست.' : 'بسته در این مرورگر ذخیره نشد.');
        } finally {
          release();
        }
      }
    };
    job.postMessage(file);
  }

  const chooser = <input className="file-picker" ref={input} type="file" hidden accept=".zip,application/zip"
    onChange={event => {
      const file = event.currentTarget.files?.[0];
      if (file) importBook(file);
      event.currentTarget.value = '';
    }} />;
  const notice = <>
    {progress !== undefined && <div className="import-notice" role="status" data-testid="import-progress">
      <Icon name="file" size={21} />
      <div><span>بستهٔ کتاب در حال بررسی و ذخیره است…</span><progress value={progress} max={1}
        aria-label="پیشرفت افزودن کتاب" /></div>
      <bdi>{new Intl.NumberFormat('fa-IR', { style: 'percent' }).format(progress)}</bdi>
    </div>}
    {error && <p className="import-error" role="alert" data-testid="import-error">{error}</p>}
  </>;

  if (route.view === 'library') {
    const catalogIds = new Set(publicBooks?.map(book => book.overview.id));
    const shelf: ShelfBook[] | undefined = ready ? [
      ...publicBooks!.map(book => ({ overview: book.overview, publicBook: book })),
      ...books!.filter(book => !catalogIds.has(book.manifest.id))
        .map(book => ({ overview: book.manifest, cover: book.cover })),
    ] : undefined;
    return <>{chooser}<Library books={shelf} positions={positions} add={showUpload}
      busy={importing.current} notice={notice} /></>;
  }

  if (!overview || !ready) return <div className="library-page" lang="fa" dir="rtl">
    {chooser}
    <SiteHeader />
    <main className="library-main missing-book">
      {notice}
      {!ready ? <p role="status">در حال باز کردن کتابخانه…</p> : <>
        <h1>بستهٔ این کتاب را اضافه کنید</h1>
        <p>بعد از انتخاب بسته، همین بخش باز می‌شود.</p>
        <button type="button" className="button primary" onClick={showUpload} disabled={importing.current}>
          <Icon name="plus" size={19} />افزودن کتاب
        </button>
      </>}
    </main>
    <SiteFooter />
  </div>;

  if (!current?.manifest || !current.archive) return <main className="reader-message" lang="fa" dir="rtl" role="status">
    {current ? 'فایل کتاب در دسترس نیست.' : 'در حال باز کردن کتاب…'}
    {current && published && <button type="button" className="button ghost" onClick={() => {
      setLoaded(undefined);
      setReaderRetry(attempt => attempt + 1);
    }}>تلاش دوباره</button>}
    <a href="#/" className="button ghost">کتابخانه</a>
  </main>;

  return <Reader key={archiveKey} manifest={current.manifest} archive={current.archive} route={route}
    routeHash={hash} historyAnchor={historyAnchor} position={positions.get(overview.id)} onPosition={record} />;
}
