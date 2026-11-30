import { readZipEntry, safePath } from './zip';
import type { Archive } from './zip';

export interface PublishedBookContent {
  kind: 'published';
  base: URL;
}
export type BookContent = Archive | PublishedBookContent;

export function isPublishedBook(content: BookContent): content is PublishedBookContent {
  return 'kind' in content && content.kind === 'published';
}

export function publishedResourceUrl(content: PublishedBookContent, path: string): URL {
  const { base } = content;
  if (!safePath(path) || base.origin !== location.origin || !base.pathname.endsWith('/') ||
      base.username || base.password || base.search || base.hash) {
    throw new Error('Invalid published book path.');
  }
  const url = new URL(path.split('/').map(encodeURIComponent).join('/'), base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error('Invalid published book path.');
  }
  return url;
}

export async function fetchPublishedFile(url: URL, options: { refresh?: boolean; signal?: AbortSignal } = {}): Promise<Response> {
  if (url.origin !== location.origin) throw new Error('Published books must be served from this site.');
  const cacheName = 'reading-room:book-files:' + new URL(import.meta.env.BASE_URL, location.href).href;
  const cache = typeof caches === 'undefined' ? undefined : await caches.open(cacheName).catch(() => undefined);
  const stored = await cache?.match(url.href, { ignoreVary: true }).catch(() => undefined);
  if (stored && !options.refresh) return stored;

  try {
    const json = url.pathname.endsWith('.json');
    const response = await fetch(url, {
      cache: options.refresh ? 'no-cache' : 'default',
      mode: 'same-origin', redirect: 'error', signal: options.signal,
      headers: json ? { Accept: 'application/json' } : undefined,
    });
    if (response.ok && (!json || response.headers.get('content-type')?.includes('json'))) {
      await cache?.put(url.href, response.clone()).catch(() => {});
    } else if (stored && response.status >= 500) {
      return stored;
    }
    return response;
  } catch (error) {
    if (stored && !options.signal?.aborted) return stored;
    throw error;
  }
}

export async function readBookResource(
  content: BookContent, path: string, type?: string, signal?: AbortSignal,
): Promise<Blob> {
  if (!isPublishedBook(content)) {
    signal?.throwIfAborted();
    const file = await readZipEntry(content, path, type);
    signal?.throwIfAborted();
    return file;
  }

  const url = publishedResourceUrl(content, path);
  const response = await fetchPublishedFile(url, { signal });
  if (!response.ok) throw new Error('Published book resource unavailable.');
  const file = await response.blob();
  return type && file.type !== type ? file.slice(0, file.size, type) : file;
}
