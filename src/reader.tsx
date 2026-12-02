import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { observeChapterImages, safeChapter } from './content';
import { copy, direction, localNumber } from './i18n';
import { Icon } from './icons';
import { ImageDialog } from './media';
import type { ZoomedImage } from './media';
import { ThemeToggle } from './theme-toggle';
import { localized, readerLink } from './types';
import type { Language, Manifest, Position, Route, Section, TocItem } from './types';
import { isPublishedBook, readBookResource } from './book-content';
import type { BookContent } from './book-content';

interface ReadingContext {
  manifest: Manifest;
  section: Section;
  language: Language;
  anchor?: string;
  routeHash: string;
  close: () => void;
}

function containsSection(item: TocItem, sectionId: string): boolean {
  return item.sectionId === sectionId || item.children.some(child => containsSection(child, sectionId));
}

function TocTree({ items, context }: { items: TocItem[]; context: ReadingContext }) {
  return <ul className="toc-list">
    {items.map((item, index) => {
      const selected = item.sectionId === context.section.id &&
        (item.fragment === context.anchor || (!context.anchor && !item.fragment));
      const title = localized(item.label, context.language);
      const link = item.sectionId ? <a href={readerLink(context.manifest.id, item.sectionId, item.fragment)}
        aria-current={selected ? 'location' : undefined}
        className={item.sectionId === context.section.id ? 'in-current-section' : undefined}
        onClick={context.close}>{title}</a> : <span>{title}</span>;
      return <li key={index}>
        {!item.children.length ? link : <details open={containsSection(item, context.section.id)}>
          <summary>{link}</summary>
          <TocTree items={item.children} context={context} />
        </details>}
      </li>;
    })}
  </ul>;
}

function Contents(context: ReadingContext) {
  const text = copy(context.language);
  const nav = useRef<HTMLElement>(null);
  const synchronized = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (synchronized.current === context.routeHash) return;
    const menu = nav.current;
    const item = menu?.querySelector('[aria-current=location], details[open] .spine-list [aria-current=page]');
    if (!menu || !item) return;
    const panel = menu.getBoundingClientRect();
    const target = item.getBoundingClientRect();
    if (target.top < panel.top || target.bottom > panel.bottom) menu.scrollTop += target.top - panel.top - 18;
    synchronized.current = context.routeHash;
  }, [context.anchor, context.routeHash]);
  return <nav ref={nav} aria-label={text.contents} className="contents-body">
    <TocTree items={context.manifest.toc} context={context} />
    <details className="all-sections" open={!context.manifest.toc.length}>
      <summary>{text.fullOrder}</summary>
      <ol className="spine-list" role="list">
        {context.manifest.readingOrder.map(section => <li key={section.id}>
          <a href={readerLink(context.manifest.id, section.id)} onClick={context.close}
            aria-current={section.id === context.section.id ? 'page' : undefined}>
            {localized(section.title, context.language)}
          </a>
        </li>)}
      </ol>
    </details>
  </nav>;
}

function MobileContents({ onClose, context }: { onClose: () => void; context: ReadingContext }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const text = copy(context.language);
  useEffect(() => {
    const modal = dialog.current;
    const previous = document.activeElement;
    modal?.showModal();
    return () => {
      if (modal?.open) modal.close();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, []);
  const close = () => dialog.current?.close();
  return <dialog ref={dialog} className="contents-dialog" lang={context.language}
    dir={direction(context.language)} aria-label={text.contents} onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="contents-dialog-inner">
      <div className="contents-heading">
        <h2>{text.contents}</h2>
        <button type="button" className="icon-button" onClick={close} aria-label={text.close}><Icon name="close" /></button>
      </div>
      <Contents {...context} close={close} />
    </div>
  </dialog>;
}

const mobileMedia = '(max-width: 900px)';

function useMobile(): boolean {
  const [mobile, setMobile] = useState(() => matchMedia(mobileMedia).matches);
  useEffect(() => {
    const query = matchMedia(mobileMedia);
    const change = () => setMobile(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return mobile;
}

function nearestAnchor(element: Element): string | undefined {
  const cursor = Math.min(315, window.innerHeight * 0.38);
  let closest: HTMLElement | undefined;
  let closestTop = -Infinity;
  let following: HTMLElement | undefined;
  let followingTop = Infinity;
  for (const candidate of element.querySelectorAll<HTMLElement>('[data-anchor][id]')) {
    const rect = candidate.getBoundingClientRect();
    if ((!rect.width && !rect.height) || rect.bottom < 0) continue;
    if (rect.top <= cursor && rect.top > closestTop) {
      closestTop = rect.top;
      closest = candidate;
    } else if (rect.top > cursor && rect.top < followingTop) {
      followingTop = rect.top;
      following = candidate;
    }
  }
  return closest?.id ?? following?.id;
}

function lastVisibleAnchor(article: Element): string | undefined {
  let id: string | undefined;
  let bottom = 0;
  for (const candidate of article.querySelectorAll<HTMLElement>('[data-anchor][id]')) {
    const rect = candidate.getBoundingClientRect();
    if (rect.top > bottom && rect.top < window.innerHeight - 8 && (rect.width || rect.height)) {
      id = candidate.id;
      bottom = rect.top;
    }
  }
  return id;
}

interface LanguageAnchor {
  anchor?: string;
  top?: number;
  lowerAnchor?: string;
}

function findAnchor(article: Element, id: string): Element | null {
  return article.querySelector('#' + CSS.escape(id));
}

function chapterOutline(items: TocItem[], chapter: string): Set<string> {
  const fragments = new Set<string>();
  function visit(entries: TocItem[]) {
    for (const item of entries) {
      if (item.sectionId === chapter && item.fragment) fragments.add(item.fragment);
      visit(item.children);
    }
  }
  visit(items);
  return fragments;
}

function outlineLocation(article: HTMLElement, fragments: Set<string>, anchor?: string): string | undefined {
  let section: string | undefined;
  for (const element of article.querySelectorAll('[id]')) {
    if (fragments.has(element.id)) section = element.id;
    if (element.id === anchor) break;
  }
  return section;
}

function figureFromEvent(target: EventTarget | null): ZoomedImage | undefined {
  if (!(target instanceof HTMLImageElement) || !target.hasAttribute('data-zoom') || !target.dataset.resource) return;
  return {
    path: target.dataset.resource,
    alt: target.alt,
    caption: target.closest('figure')?.querySelector('figcaption')?.textContent?.trim(),
  };
}

interface ReaderProps {
  manifest: Manifest;
  archive: BookContent;
  route: Extract<Route, { view: 'read' }>;
  routeHash: string;
  historyAnchor?: string;
  position?: Position;
  onPosition: (position: Position) => void;
}

export function Reader({ manifest, archive, route, routeHash, historyAnchor, position, onPosition }: ReaderProps) {
  // Old positions stored the active language, including the previous English default.
  const [preferredLanguage, setPreferredLanguage] = useState(position?.preferredLanguage);
  const language = manifest.languages.includes('fa') && preferredLanguage !== 'en' ? 'fa' : 'en';
  const [sideVisible, setSideVisible] = useState(true);
  const [mobileContents, setMobileContents] = useState(false);
  const [zoomed, setZoomed] = useState<ZoomedImage>();
  const [reading, setReading] = useState<{ path: string; html?: string; offline?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const [visibleAnchor, setVisibleAnchor] = useState<string>();
  const article = useRef<HTMLElement>(null);
  const mobile = useMobile();
  const text = copy(language);
  const savedSection = manifest.readingOrder.find(item => item.id === position?.section);
  const sectionId = route.section ?? savedSection?.id ?? manifest.readingOrder[0].id;
  const sectionIndex = manifest.readingOrder.findIndex(section => section.id === sectionId);
  const section = manifest.readingOrder[sectionIndex];
  const path = section ? localized(section.files, language) : undefined;
  const html = reading?.path === path ? reading?.html : undefined;
  const outline = useMemo(() => chapterOutline(manifest.toc, sectionId), [manifest.toc, sectionId]);
  const pendingLanguageAnchor = useRef<LanguageAnchor | undefined>(undefined);
  const explicitAnchor = useRef<{ id: string; y: number } | undefined>(undefined);
  const lastPosition = useRef<Position | undefined>(undefined);
  const initialPosition = useRef(position);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    void readBookResource(archive, path, 'text/html', controller.signal).then(async data => {
      const text = await data.text();
      if (!controller.signal.aborted) setReading({ path, html: text });
    }).catch(() => {
      if (!controller.signal.aborted) setReading({ path, offline: isPublishedBook(archive) && !navigator.onLine });
    });
    return () => controller.abort();
  }, [archive, path, attempt]);

  useLayoutEffect(() => {
    const host = article.current;
    if (!host || html === undefined || !section) return;
    host.replaceChildren(safeChapter(html, manifest.id, section.id,
      new Set(manifest.readingOrder.map(entry => entry.id)), language));
    return observeChapterImages(host, archive);
  }, [archive, html, language, manifest, section]);

  const save = useCallback((id?: string) => {
    const previous = lastPosition.current;
    if (previous?.section === sectionId && previous.preferredLanguage === preferredLanguage && previous.anchor === id) return;
    const next: Position = { bookId: manifest.id, section: sectionId, anchor: id, preferredLanguage, updatedAt: Date.now() };
    lastPosition.current = next;
    setVisibleAnchor(article.current && id ? outlineLocation(article.current, outline, id) : undefined);
    onPosition(next);
    if (location.hash === routeHash) {
      try { history.replaceState({ ...history.state, readingHash: routeHash, readingAnchor: id }, ''); }
      catch { /* The current anchor is already saved locally if the browser throttles history writes. */ }
    }
  }, [manifest.id, onPosition, outline, preferredLanguage, routeHash, sectionId]);

  const currentAnchor = useCallback(() => {
    const host = article.current;
    if (!host) return undefined;
    const exact = explicitAnchor.current;
    if (exact && Math.abs(window.scrollY - exact.y) < 24) return exact.id;
    explicitAnchor.current = undefined;
    return nearestAnchor(host);
  }, []);

  useLayoutEffect(() => {
    const host = article.current;
    if (!host || html === undefined) return;
    const languageAnchor = pendingLanguageAnchor.current;
    pendingLanguageAnchor.current = undefined;
    const restored = !route.section && initialPosition.current?.section === sectionId
      ? initialPosition.current.anchor : undefined;
    const targetId = languageAnchor ? languageAnchor.anchor : historyAnchor ?? route.anchor ?? restored;
    const target = targetId && findAnchor(host, targetId);
    if (!target || !targetId) {
      window.scrollTo(0, 0);
      explicitAnchor.current = undefined;
      save(currentAnchor());
      return;
    }

    const place = () => {
      if (location.hash !== routeHash) return;
      if (languageAnchor?.top !== undefined) {
        const rect = target.getBoundingClientRect();
        const lower = languageAnchor.lowerAnchor && findAnchor(host, languageAnchor.lowerAnchor);
        let shift = rect.top - languageAnchor.top;
        if (lower) {
          const minimumShift = lower.getBoundingClientRect().top - window.innerHeight + 25;
          if (minimumShift <= rect.bottom - 86) shift = Math.max(shift, minimumShift);
        }
        window.scrollBy(0, shift);
      } else {
        target.scrollIntoView({ block: 'start' });
      }
      explicitAnchor.current = { id: targetId, y: window.scrollY };
      save(targetId);
    };
    place();

    // Font metrics and nearby lazy figures can change while a deep link is being laid out.
    // Keep its destination pinned briefly, and stop as soon as the reader interacts.
    let settling = true;
    const observer = new ResizeObserver(place);
    const interactions = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const stop = () => {
      settling = false;
      observer.disconnect();
      for (const event of interactions) window.removeEventListener(event, stop, true);
    };
    for (const event of interactions) window.addEventListener(event, stop, { capture: true, passive: true });
    observer.observe(host);
    void document.fonts.ready.then(() => { if (settling) place(); });
    const settleLimit = setTimeout(stop, 1400);
    return () => {
      clearTimeout(settleLimit);
      stop();
    };
  }, [currentAnchor, historyAnchor, html, route.anchor, route.section, routeHash, save, sectionId]);

  useEffect(() => {
    if (html === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (location.hash === routeHash) save(currentAnchor());
    };
    const schedule = () => { timer ??= setTimeout(measure, 90); };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('pagehide', measure);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('pagehide', measure);
    };
  }, [currentAnchor, html, routeHash, save]);

  function switchLanguage(next: Language) {
    if (language === next) return;
    const anchor = currentAnchor();
    const host = article.current;
    const element = anchor && host ? findAnchor(host, anchor) : undefined;
    pendingLanguageAnchor.current = {
      anchor,
      top: element?.getBoundingClientRect().top,
      lowerAnchor: host && !explicitAnchor.current ? lastVisibleAnchor(host) : undefined,
    };
    setPreferredLanguage(next);
  }

  function handleLink(event: ReactMouseEvent<HTMLElement>) {
    const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
    const href = target?.getAttribute('href');
    if (href && href === location.hash && route.anchor && article.current) {
      const destination = findAnchor(article.current, route.anchor);
      if (destination) {
        event.preventDefault();
        destination.scrollIntoView({ block: 'start' });
        explicitAnchor.current = { id: route.anchor, y: window.scrollY };
        save(route.anchor);
      }
    }
  }

  function zoomOnClick(event: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>) {
    if ('key' in event && event.key !== 'Enter' && event.key !== ' ') return;
    const image = figureFromEvent(event.target);
    if (image) {
      event.preventDefault();
      setZoomed(image);
    }
  }

  if (!section) return <main className="reader-message" lang={language} dir={direction(language)}>
    <p>{text.notFound}</p><a href="#/" className="button secondary">{text.library}</a>
  </main>;

  const context: ReadingContext = {
    section, manifest, language, anchor: visibleAnchor, routeHash, close: () => setMobileContents(false),
  };
  const step = (item: Section | undefined, next: boolean) => item ? <a
    href={readerLink(manifest.id, item.id)} className="chapter-step">
    <Icon name={next === (language === 'fa') ? 'left' : 'right'} />
    <span><span className="step-label">{next ? text.next : text.previous}</span>{localized(item.title, language)}</span>
  </a> : <span />;

  return <div className="reader" lang={language} dir={direction(language)}>
    <header className="reader-bar">
      <div className="reader-bar-inner">
        <div className="reader-bar-start">
          <a className="reader-library button ghost" href="#/"><Icon name="book" /><span>{text.library}</span></a>
          <span className="bar-divider" aria-hidden="true" />
          <button type="button" className="button ghost contents-toggle" data-testid="contents-toggle"
            aria-expanded={mobile ? mobileContents : sideVisible}
            aria-label={(mobile ? mobileContents : sideVisible) ? text.hideContents : text.openContents}
            onClick={() => mobile ? setMobileContents(!mobileContents) : setSideVisible(!sideVisible)}>
            <Icon name="menu" /><span>{text.contents}</span>
          </button>
        </div>
        <div className="reader-bar-center">
          <span className="reader-book-title">{language === 'fa' ? manifest.titleFa ?? manifest.title : manifest.title}</span>
        </div>
        <div className="reader-bar-end">
          <div className="language-switch" role="group" aria-label={text.language} dir="ltr">
            {manifest.languages.map(item => <button type="button" key={item} data-testid={'language-' + item}
              lang={item} dir={direction(item)} aria-pressed={language === item} onClick={() => switchLanguage(item)}>
              {item === 'en' ? 'English' : 'فارسی'}
              {item === 'fa' && manifest.translationStatus === 'partial' && <small className="language-preview">آزمایشی</small>}
            </button>)}
          </div>
          <ThemeToggle language={language} />
        </div>
      </div>
    </header>
    <div className={sideVisible ? 'reader-frame with-contents' : 'reader-frame'}>
      {!mobile && sideVisible && <aside className="contents-sidebar">
        <div className="contents-heading"><h2>{text.contents}</h2>
          <span aria-hidden="true" className="section-progress" dir="ltr">
            {localNumber(sectionIndex + 1, language)} / {localNumber(manifest.readingOrder.length, language)}
          </span>
        </div>
        <Contents {...context} />
      </aside>}
      <main className="reading-main">
        <p className="section-progress reading-progress" dir="ltr" aria-hidden="true">
          {localNumber(sectionIndex + 1, language)} / {localNumber(manifest.readingOrder.length, language)}
        </p>
        {language === 'fa' && manifest.translationStatus === 'partial' &&
          <p className="translation-note">ترجمهٔ فارسی در حال تکمیل است. بخش‌های ترجمه‌نشده به انگلیسی نمایش داده می‌شوند.</p>}
        {html === undefined && (reading?.path === path
          ? <div className="reader-message" data-testid="read-unavailable">
            <p role="status">{reading?.offline ? text.offlineUnread : text.failed}</p>
            {isPublishedBook(archive) && <button
              type="button"
              className="button secondary"
              onClick={() => { setReading(undefined); setAttempt(attempt + 1); }}
            >{text.retry}</button>}
          </div>
          : <p className="reader-message" role="status">{text.opening}</p>)}
        {html !== undefined && <article ref={article} className="prose" data-testid="reading-content"
          tabIndex={-1} lang={language} dir={direction(language)}
          aria-label={localized(section.title, language)}
          onClick={event => { handleLink(event); zoomOnClick(event); }} onKeyDown={zoomOnClick} />}
        <nav className="chapter-navigation" aria-label={localized(section.title, language)}>
          {step(manifest.readingOrder[sectionIndex - 1], false)}
          {step(manifest.readingOrder[sectionIndex + 1], true)}
        </nav>
      </main>
    </div>
    {mobile && mobileContents && <MobileContents onClose={() => setMobileContents(false)} context={context} />}
    {zoomed && <ImageDialog image={zoomed} archive={archive} language={language} onClose={() => setZoomed(undefined)} />}
  </div>;
}
