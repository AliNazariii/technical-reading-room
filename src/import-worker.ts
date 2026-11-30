import { validateManifest } from './manifest';
import { openZip, readZipEntry, imageType } from './zip';
import type { Manifest } from './types';
import type { Archive } from './zip';

export type ImportMessage =
  | { type: 'progress'; fraction: number }
  | { type: 'complete'; manifest: Manifest; archive: Archive; cover?: Blob }
  | { type: 'error'; message: string };

function report(message: ImportMessage) {
  self.postMessage(message);
}

self.addEventListener('message', (event: MessageEvent<File>) => {
  void importBook(event.data);
});

async function importBook(file: File) {
  try {
    const archive = await openZip(file);
    const manifestEntry = archive.entries.get('manifest.json');
    if (!manifestEntry || manifestEntry.size > 4 * 1024 * 1024) {
      throw new Error('این ZIP فهرست معتبر کتاب را ندارد.');
    }
    const manifestFile = await readZipEntry(archive, 'manifest.json', 'application/json', true);
    const manifest = validateManifest(JSON.parse(await manifestFile.text()), archive.entries);
    let cover: Blob | undefined;
    let count = 0;
    for (const path of archive.entries.keys()) {
      if (path !== 'manifest.json') {
        const data = await readZipEntry(archive, path, imageType(path), true);
        if (path === manifest.cover) cover = data;
      }
      report({ type: 'progress', fraction: ++count / archive.entries.size * 0.96 });
    }
    report({ type: 'complete', manifest, archive, cover });
  } catch (error) {
    report({ type: 'error', message: error instanceof Error && /[\u0600-\u06ff]/.test(error.message)
      ? error.message : 'بستهٔ کتاب خوانده نشد. یک فایل ZIP سالم و سازگار را انتخاب کنید.' });
  }
}
