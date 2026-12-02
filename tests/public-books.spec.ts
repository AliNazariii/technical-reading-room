import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, relative } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Manifest } from '../src/types';

const prefix = '/technical-reading-room/';
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

async function servePublishedFixture() {
  const entries = JSON.parse(execFileSync('python3', [
    '-c', 'import base64,json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({n:base64.b64encode(z.read(n)).decode() for n in z.namelist()}))',
    process.env.TEST_BOOK_ILLUSTRATED!,
  ], { encoding: 'utf8' })) as Record<string, string>;
  const book = JSON.parse(Buffer.from(entries['manifest.json'], 'base64').toString()) as Manifest;
  const root = `${prefix}books/${book.id}/${book.contentVersion}/`;
  const cover = 'assets/catalog-cover.png';
  const picture = Object.keys(entries).find((path) => path.endsWith('.png'))!;
  const catalog = `${prefix}books/catalog.json`;
  const routes = new Map<string, Buffer>();
  for (const item of readdirSync('dist', { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue;
    const path = join(item.parentPath, item.name);
    routes.set(prefix + relative('dist', path).replaceAll('\\', '/'), readFileSync(path));
  }
  routes.set(prefix, routes.get(`${prefix}index.html`)!);
  for (const [path, bytes] of Object.entries(entries)) routes.set(root + path, Buffer.from(bytes, 'base64'));
  routes.set(root + cover, Buffer.from(entries[picture], 'base64'));
  routes.set(root + 'manifest.json', Buffer.from(JSON.stringify({ ...book, cover })));
  routes.set(catalog, Buffer.from(JSON.stringify({
    schemaVersion: 1,
    books: [{
      id: book.id, title: book.title, titleFa: book.titleFa, authors: book.authors,
      edition: book.edition, contentVersion: book.contentVersion, cover,
      readingOrder: book.readingOrder.map(({ id, title }) => ({ id, title })),
    }],
  })));

  const requests: string[] = [];
  const server = createServer((request, response) => {
    const path = new URL(request.url!, 'http://127.0.0.1').pathname;
    requests.push(path);
    const body = routes.get(path);
    if (!body) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': path === prefix ? mime['.html'] : mime[extname(path)] ?? 'application/octet-stream' });
    response.end(body);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${prefix}`, book, root, cover, catalog, requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test('the white default and the saved theme work in the library and both reading languages', async ({ page }) => {
  const fixture = await servePublishedFixture();
  const root = page.locator('html');
  const paper = 'rgb(255, 255, 255)';
  const charcoal = 'rgb(24, 27, 26)';
  const persianTheme = page.getByRole('button', { name: 'حالت تاریک' });
  const englishTheme = page.getByRole('button', { name: 'Dark mode' });

  try {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(fixture.url);
    await expect(root).toHaveCSS('background-color', paper);
    await expect(persianTheme).toHaveAttribute('aria-pressed', 'false');
    await persianTheme.press('Space');
    await expect(root).toHaveCSS('background-color', charcoal);
    await expect(persianTheme).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('book-card').getByRole('link').click();
    const content = page.getByTestId('reading-content');
    await expect(content).toHaveAttribute('lang', 'fa');
    await expect(persianTheme).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('language-en').click();
    await expect(content).toHaveAttribute('lang', 'en');
    await expect(englishTheme).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(content).toHaveAttribute('lang', 'en');
    await expect(root).toHaveCSS('background-color', charcoal);
    await expect(englishTheme).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('language-fa').click();
    await expect(content).toHaveAttribute('lang', 'fa');
    await expect(persianTheme).toHaveAttribute('aria-pressed', 'true');
    await persianTheme.click();
    await expect(root).toHaveCSS('background-color', paper);
    await page.getByRole('link', { name: 'کتابخانه', exact: true }).click();
    await page.reload();
    await expect(persianTheme).toHaveAttribute('aria-pressed', 'false');
    await expect(root).toHaveCSS('background-color', paper);
  } finally {
    await fixture.close();
  }
});

test('a regular public URL opens books directly, loads only the requested chapter, and caches visited content', async ({ page, context }) => {
  const fixture = await servePublishedFixture();
  const { url, book, root, cover, catalog, requests } = fixture;
  const first = book.readingOrder[0];
  const read = (chapter: string, anchor?: string) => `${url}#/read/${book.id}/${chapter}${anchor ? `/${anchor}` : ''}`;
  let picked = false;
  page.on('filechooser', () => { picked = true; });

  try {
    await page.goto(url);
    const card = page.getByTestId('book-card');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute('data-book-id', book.id);
    await expect.poll(() => requests.includes(root + cover)).toBe(true);
    expect([...new Set(requests.filter((path) => path.startsWith(prefix + 'books/')))].sort()).toEqual([catalog, root + cover].sort());

    await card.getByRole('link', { name: /شروع مطالعه/ }).click();
    const content = page.getByTestId('reading-content');
    await expect(content).toHaveAttribute('lang', 'fa');
    await expect(content).toContainText('لاگ دنباله‌ای از رکوردهاست.');
    expect([...new Set(requests.filter((path) => path.startsWith(prefix + 'books/')))].sort())
      .toEqual([catalog, root + cover, root + 'manifest.json', root + first.files.fa].sort());
    expect(picked).toBe(false);

    await page.goto(read('log', 'fig-commit-window'));
    const figure = content.locator('#fig-commit-window');
    await expect(figure).toBeInViewport();
    await page.getByTestId('language-en').click();
    await expect(content).toHaveAttribute('lang', 'en');
    await expect(figure).toBeInViewport();
    await page.reload();
    await expect(figure).toBeInViewport();
    await expect(figure.locator('figcaption')).toContainText('A synced record can be replayed');
    await page.getByTestId('language-fa').click();
    await expect(content).toHaveAttribute('lang', 'fa');
    await expect(figure).toBeInViewport();
    await expect(figure.locator('figcaption')).toContainText(/شکل [1۱]/u);
    const image = figure.locator('img');
    await expect.poll(() => image.evaluate((item: HTMLImageElement) => item.naturalWidth)).toBe(560);
    await expect(page.getByTestId('chapter-figures')).toHaveCount(0);
    await expect(page.getByRole('link', { name: /مرور تصویری فصل|Chapter figures/i })).toHaveCount(0);
    await image.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(figure).toBeInViewport();
    await page.goto(`${url}#/figures/${book.id}/log`);
    await expect(content.getByRole('heading', { name: 'لاگ ثبت تغییرات' })).toBeVisible();
    await expect(page).toHaveURL(read('log'));

    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.close();
    await context.setOffline(true);
    const offline = await context.newPage();
    await offline.goto(read('log', 'fig-commit-window'));
    expect(await offline.evaluate(() => navigator.onLine)).toBe(false);
    await expect(offline.getByTestId('reading-content')).toHaveAttribute('lang', 'fa');
    await expect(offline.locator('#fig-commit-window')).toBeInViewport();
    await expect.poll(() => offline.locator('#fig-commit-window img').evaluate((item: HTMLImageElement) => item.naturalWidth)).toBe(560);
    await offline.goto(read('recovery'));
    await expect(offline.getByTestId('read-unavailable')).toContainText(/آفلاین|offline/i);
    const retry = offline.getByRole('button', { name: /دوباره|try again/i });
    await expect(retry).toBeVisible();
    await context.setOffline(false);
    await retry.click();
    await expect(offline.getByTestId('reading-content').getByRole('heading', { name: 'بازیابی' })).toBeVisible();
    await offline.goto(`${url}#/install/${book.id}/${book.contentVersion}/retired`);
    await expect(offline.getByTestId('reading-content')).toBeVisible();
    await expect(offline).toHaveURL(current => current.hash === `#/read/${book.id}`);
    await expect(offline.getByTestId('install-complete')).toHaveCount(0);
    await expect(offline.getByTestId('install-error')).toHaveCount(0);
    expect(requests.filter((path) => /\.(?:sealed|zip)$/u.test(path))).toEqual([]);
  } finally {
    await fixture.close();
  }
});

test('a saved position from the old English default resumes in Persian at the same place', async ({ page }) => {
  const { url, book, close } = await servePublishedFixture();
  try {
    await page.goto(url);
    const card = page.getByTestId('book-card');
    await expect(card).toBeVisible();
    await page.evaluate((bookId) => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('technical-reading-room');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction('positions', 'readwrite');
        transaction.oncomplete = () => { database.close(); resolve(); };
        transaction.onabort = () => { database.close(); reject(transaction.error); };
        transaction.objectStore('positions').put({
          bookId, section: 'log', anchor: 'fig-commit-window', language: 'en', updatedAt: Date.now(),
        });
      };
    }), book.id);

    await page.reload();
    await expect(card).toContainText('لاگ ثبت تغییرات');
    await card.getByRole('link', { name: /ادامهٔ مطالعه/ }).click();
    const content = page.getByTestId('reading-content');
    await expect(content).toHaveAttribute('lang', 'fa');
    await expect(content.locator('#fig-commit-window')).toBeInViewport();
  } finally {
    await close();
  }
});
