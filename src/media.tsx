import { useEffect, useRef, useState } from 'react';
import { loadImage, imageObjectUrl } from './content';
import { readingRuns } from './bidi';
import { copy, direction } from './i18n';
import { Icon } from './icons';
import type { Language } from './types';
import type { BookContent } from './book-content';

export function CoverImage({ blob, archive, path }: { blob?: Blob; archive?: BookContent; path?: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let url: string | undefined;
    const controller = new AbortController();
    setSrc(undefined);
    const image = blob ? imageObjectUrl(blob) : archive && path ? loadImage(archive, path, controller.signal) : undefined;
    void image?.then(value => {
      url = value;
      if (controller.signal.aborted) URL.revokeObjectURL(value);
      else setSrc(value);
    }).catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [archive, blob, path]);
  return src ? <img className="book-cover-image" src={src} alt="" decoding="async" onError={() => setSrc(undefined)} /> : null;
}

function AssetImage({ archive, path, alt, language }: {
  archive: BookContent; path: string; alt: string; language: Language;
}) {
  const [result, setResult] = useState<{ path: string; url?: string }>();
  useEffect(() => {
    let url: string | undefined;
    const controller = new AbortController();
    void loadImage(archive, path, controller.signal).then(value => {
      url = value;
      if (controller.signal.aborted) URL.revokeObjectURL(value);
      else setResult({ path, url });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ path });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [archive, path]);
  const current = result?.path === path ? result : undefined;
  return <span className="asset-image">
    {current?.url && <img src={current.url} alt={alt} decoding="async"
      onError={() => setResult({ path })} />}
    {current && !current.url && <span className="image-unavailable">{copy(language).imageUnavailable}</span>}
  </span>;
}

function LocalizedText({ value, language }: { value: string; language: Language }) {
  return language === 'en' ? value : readingRuns(value).map((part, index) =>
    part.ltr ? <bdi dir="ltr" key={index}>{part.text}</bdi> : part.text);
}

export interface ZoomedImage {
  path: string;
  alt: string;
  caption?: string;
}

export function ImageDialog({ image, archive, language, onClose }: {
  image: ZoomedImage; archive: BookContent; language: Language; onClose: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoomed, setZoomed] = useState(false);
  const text = copy(language);
  useEffect(() => {
    const dialog = modal.current;
    const previousFocus = document.activeElement;
    dialog?.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={modal} className="image-dialog" lang={language} dir={direction(language)}
    aria-label={image.alt || text.figureZoom} onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) modal.current?.close(); }}>
    <div className="image-dialog-inner">
      <div className="dialog-toolbar">
        <button className="button ghost" type="button" aria-pressed={zoomed} onClick={() => {
          setZoomed(!zoomed);
          if (zoomed) viewport.current?.scrollTo(0, 0);
        }}><Icon name="zoom" />{zoomed ? text.zoomOut : text.zoomIn}</button>
        <button type="button" className="icon-button" aria-label={text.close} onClick={() => modal.current?.close()}>
          <Icon name="close" />
        </button>
      </div>
      <div className={zoomed ? 'zoom-viewport zoomed' : 'zoom-viewport'} ref={viewport} dir="ltr">
        <AssetImage archive={archive} path={image.path} alt={image.alt} language={language} />
      </div>
      {image.caption && <p className="dialog-caption"><LocalizedText value={image.caption} language={language} /></p>}
    </div>
  </dialog>;
}
