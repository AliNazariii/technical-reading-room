import type { Book, Position } from './types';
import type { Archive } from './zip';

const databaseName = 'technical-reading-room';
let databasePromise: Promise<IDBDatabase> | undefined;

type StoredBook = Omit<Book, 'cover'> & { cover?: Blob | ArrayBuffer; coverType?: string };
type StoredArchive = Omit<Archive, 'blob'> & { blob: Blob | ArrayBuffer };

function database(): Promise<IDBDatabase> {
  databasePromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('books', { keyPath: 'manifest.id' });
      request.result.createObjectStore('archives');
      request.result.createObjectStore('positions', { keyPath: 'bookId' });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        databasePromise = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => {
      databasePromise = undefined;
      reject(request.error);
    };
  });
  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionFinished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function getShelf(): Promise<{ books: Book[]; positions: Position[] }> {
  const transaction = (await database()).transaction(['books', 'positions']);
  const [books, positions] = await Promise.all([
    requestResult<StoredBook[]>(transaction.objectStore('books').getAll()),
    requestResult<Position[]>(transaction.objectStore('positions').getAll()),
  ]);
  return {
    books: books.map(({ manifest, cover, coverType }) => ({
      manifest,
      cover: cover instanceof ArrayBuffer ? new Blob([cover], { type: coverType }) : cover,
    })),
    positions,
  };
}

export async function getArchive(id: string): Promise<Archive | undefined> {
  const store = (await database()).transaction('archives').objectStore('archives');
  const archive = await requestResult<StoredArchive | undefined>(store.get(id));
  if (archive) return {
    entries: archive.entries,
    blob: archive.blob instanceof ArrayBuffer ? new Blob([archive.blob], { type: 'application/zip' }) : archive.blob,
  };
}

async function persistBook(book: StoredBook, archive: StoredArchive): Promise<void> {
  const transaction = (await database()).transaction(['books', 'archives', 'positions'], 'readwrite');
  const done = transactionFinished(transaction);
  const books = transaction.objectStore('books');
  const positions = transaction.objectStore('positions');
  const id = book.manifest.id;
  const current = books.get(id);
  current.onsuccess = () => {
    const previous = current.result as StoredBook | undefined;
    if (previous?.manifest.contentVersion === book.manifest.contentVersion) return;
    books.put(book);
    transaction.objectStore('archives').put(archive, id);
    const positionRequest = positions.get(id);
    positionRequest.onsuccess = () => {
      const position = positionRequest.result as Position | undefined;
      if (position && !book.manifest.readingOrder.some(section => section.id === position.section)) {
        positions.delete(id);
      }
    };
  };
  await done;
}

export async function saveImportedBook(book: Book, archive: Archive): Promise<void> {
  try {
    await persistBook(book, archive);
  } catch (failure) {
    if (!(failure instanceof DOMException) || failure.name !== 'UnknownError' ||
      !failure.message.includes('preparing Blob/File data')) throw failure;
    // Some WebKit contexts cannot persist Blob handles. Retry after the failed transaction rolls back.
    const [cover, bytes] = await Promise.all([book.cover?.arrayBuffer(), archive.blob.arrayBuffer()]);
    await persistBook({ manifest: book.manifest, cover, coverType: book.cover?.type },
      { entries: archive.entries, blob: bytes });
  }
}

export async function savePosition(position: Position): Promise<void> {
  const transaction = (await database()).transaction('positions', 'readwrite');
  const done = transactionFinished(transaction);
  const store = transaction.objectStore('positions');
  const existing = store.get(position.bookId);
  existing.onsuccess = () => {
    const previous = existing.result as Position | undefined;
    if (!previous || previous.updatedAt <= position.updatedAt) store.put(position);
  };
  await done;
}
