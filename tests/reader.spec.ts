import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import type { Manifest } from '../src/types';

const content = (page: Page) => page.getByTestId('reading-content');
const card = (page: Page) => page.getByTestId('book-card');
const read = (id: string, section: string, fragment?: string) =>
  `#/read/${[id, section, fragment].filter(Boolean).map((part) => encodeURIComponent(part!)).join('/')}`;

async function addBook(page: Page, path: string) {
  await page.locator('input[type=file]').first().setInputFiles(path);
}

async function setLanguage(page: Page, language: 'en' | 'fa') {
  await page.getByTestId(`language-${language}`).click();
  await expect(content(page)).toHaveAttribute('lang', language);
}

async function waitForOfflineShell(page: Page) {
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
}

async function storedVersion(page: Page, id: string) {
  return page.evaluate((bookId) => new Promise<string | undefined>((resolve, reject) => {
    const opened = indexedDB.open('technical-reading-room');
    opened.onerror = () => reject(opened.error);
    opened.onsuccess = () => {
      const database = opened.result;
      const transaction = database.transaction('books');
      const lookup = transaction.objectStore('books').get(bookId);
      lookup.onsuccess = () => resolve(lookup.result?.manifest.contentVersion);
      lookup.onerror = () => reject(lookup.error);
      transaction.oncomplete = () => database.close();
    };
  }), id);
}

async function capture(page: Page, filename: string) {
  const directory = process.env.BROWSER_CAPTURE_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: join(directory, filename) });
}

function readPackageManifest(file: string): Manifest {
  return JSON.parse(execFileSync('python3', [
    '-c', 'import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read("manifest.json"))', file,
  ], { encoding: 'utf8' })) as Manifest;
}

async function hasHorizontalScroll(node: Locator) {
  return node.evaluate((element) => {
    for (let current: Element | null = element; current && current.tagName !== 'ARTICLE'; current = current.parentElement) {
      if (current.scrollWidth > current.clientWidth && ['auto', 'scroll'].includes(getComputedStyle(current).overflowX)) return true;
    }
    return false;
  });
}

async function followSectionLink(page: Page, manifest: Manifest, avoidedSection: string, language: 'en' | 'fa') {
  const currentPrefix = read(manifest.id, avoidedSection);
  const section = manifest.readingOrder.find((entry) => entry.id === avoidedSection)!;
  await expect(content(page)).toHaveAttribute('aria-label', section.title[language] ?? section.title.en);
  const links = await content(page).locator('a[href^="#/read/"]').evaluateAll((anchors) =>
    anchors.map((anchor) => anchor.getAttribute('href')!).filter(Boolean));
  const next = links.find((href) => !href.startsWith(`${currentPrefix}/`) && href.split('/').length === 5);
  expect(next).toBeDefined();
  if (!next) return;
  const id = decodeURIComponent(next.split('/')[4]);
  await content(page).locator(`a[href=${JSON.stringify(next)}]`).first().click();
  await expect(page).toHaveURL((url) => url.hash === next);
  await expect(content(page).locator(`[id=${JSON.stringify(id)}]`)).toBeInViewport();
  return decodeURIComponent(next.split('/')[3]);
}

test('a deep link waits for import, survives a reload, and follows nested and footnote links', async ({ page }) => {
  await page.goto(read('durable-logs', 'log', 'durability-mark'));
  await expect(page.getByRole('heading', { name: 'بستهٔ این کتاب را اضافه کنید' })).toBeVisible();
  await capture(page, 'missing-book-desktop.png');
  await addBook(page, process.env.TEST_BOOK!);
  const marker = content(page).locator('#durability-mark');
  await expect(marker).toBeInViewport();
  await page.reload();
  await expect(marker).toBeInViewport();
  await expect(page.getByTestId('chapter-figures')).toHaveCount(0);

  const footnote = content(page).locator('#note-1');
  await content(page).locator('a[href$="/note-1"]').click();
  await expect(footnote).toBeInViewport();
  await footnote.locator('a').click();
  await expect(content(page).locator('#note-ref')).toBeInViewport();
  await page.goBack();
  await expect(footnote).toBeInViewport();

  await page.goto(read('durable-logs', 'index'));
  await content(page).getByRole('link', { name: 'مرز ماندگاری', exact: true }).click();
  await expect(marker).toBeInViewport();
  await expect(page).toHaveURL(/\/log\/durability-mark$/);
});

test('a reopened tab retains language and position through reimport and update', async ({ page, context }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { name: 'اولین کتاب را اضافه کنید' })).toBeVisible();
  await capture(page, 'library-empty-desktop.png');
  await addBook(page, process.env.TEST_BOOK!);
  await expect(card(page)).toHaveCount(1);
  await addBook(page, process.env.TEST_BOOK!);
  await expect(card(page)).toHaveCount(1);

  await page.goto(read('durable-logs', 'log', 'fig-commit-window'));
  await expect(content(page).locator('#fig-commit-window')).toBeInViewport();
  await expect(content(page).locator('figcaption')).toContainText(/شکل [1۱]/);
  await capture(page, 'reader-fa-desktop.png');
  await setLanguage(page, 'en');
  await expect(content(page).locator('#fig-commit-window')).toBeInViewport();
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto('./');
  await expect(card(reopened)).toHaveCount(1);
  await addBook(reopened, process.env.TEST_BOOK_UPDATE!);
  await expect.poll(() => storedVersion(reopened, 'durable-logs')).toBe('2');
  await expect(card(reopened)).toHaveCount(1);
  await card(reopened).locator('a, button').filter({ hasText: /ادامه|مطالعه|read/i }).first().click();
  await expect(content(reopened)).toHaveAttribute('lang', 'en');
  await expect(content(reopened).locator('#fig-commit-window')).toBeInViewport();

  await reopened.goto('./');
  await reopened.locator('input[type=file]').first().setInputFiles({
    name: 'damaged.book.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('Damaged ZIP file'),
  });
  await expect(reopened.getByTestId('import-error')).toBeVisible();
  await expect(card(reopened)).toHaveCount(1);

  await reopened.evaluate(() => {
    const nativePut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = nativePut.call(this, value, key);
      if (this.name === 'archives') {
        Object.defineProperty(this.transaction, 'error', {
          value: new DOMException('Simulated IndexedDB quota failure', 'QuotaExceededError'),
        });
        this.transaction.abort();
      }
      return request;
    };
  });
  await addBook(reopened, process.env.TEST_BOOK_ILLUSTRATED!);
  await expect(reopened.getByTestId('import-error')).toHaveText('فضای ذخیره‌سازی مرورگر کافی نیست.');
  await expect(card(reopened)).toHaveCount(1);
  await expect.poll(() => storedVersion(reopened, 'durable-logs')).toBe('2');
  await expect.poll(() => storedVersion(reopened, 'durable-logs-illustrated')).toBeUndefined();
});

test('an imported ZIP persists if IndexedDB refuses to store blobs', async ({ page }) => {
  await page.addInitScript(() => {
    const nativePut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      const request = nativePut.call(this, value, key);
      if (this.name === 'archives' && value?.blob instanceof Blob) {
        const transaction = this.transaction;
        queueMicrotask(() => {
          document.documentElement.dataset.simulatedBlobFailure = 'true';
          Object.defineProperty(transaction, 'error', {
            value: new DOMException('Error preparing Blob/File data to be stored in object store', 'UnknownError'),
          });
          transaction.abort();
        });
      }
      return request;
    };
  });
  await page.goto('./');
  await addBook(page, process.env.TEST_BOOK!);
  await expect(card(page)).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('data-simulated-blob-failure', 'true');
  await page.reload();
  await card(page).getByRole('link', { name: /شروع مطالعه/ }).click();
  await expect(content(page)).toContainText('لاگ دنباله‌ای از رکوردهاست.');
});

test('an imported book opens an unread chapter and its inline figure offline in both languages', async ({ page, context }) => {
  const id = 'durable-logs-illustrated';
  await page.goto('./');
  await addBook(page, process.env.TEST_BOOK_ILLUSTRATED!);
  await expect(card(page)).toHaveCount(1);
  await waitForOfflineShell(page);
  await page.close();
  await context.setOffline(true);

  const offline = await context.newPage();
  await offline.goto(read(id, 'log', 'fig-commit-window'));
  expect(await offline.evaluate(() => navigator.onLine)).toBe(false);
  await expect(content(offline).getByRole('heading', { name: 'لاگ ثبت تغییرات' })).toBeVisible();
  expect(await offline.evaluate(async () => {
    const latin = await document.fonts.load('16px Inter', 'Reading');
    const persian = await document.fonts.load('16px Vazirmatn', 'فارسی، ۱۲۳');
    const latinInPersianFace = await document.fonts.load('16px Vazirmatn', 'Reading');
    return { latin: latin[0]?.status, persian: persian[0]?.status, latinInPersianFace: latinInPersianFace.length };
  })).toEqual({ latin: 'loaded', persian: 'loaded', latinInPersianFace: 0 });
  const figure = content(offline).locator('#fig-commit-window');
  const image = figure.locator('img[data-zoom]');
  await expect(figure).toBeInViewport();
  await expect(figure).toContainText(/شکل [1۱]/);
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(560);
  await expect(offline.getByTestId('chapter-figures')).toHaveCount(0);
  await setLanguage(offline, 'en');
  await expect(figure).toContainText('A synced record can be replayed');
  await setLanguage(offline, 'fa');
  await expect(figure).toContainText(/شکل [1۱]/);
  await expect(figure).toBeInViewport();
  await image.press('Enter');
  await expect(offline.getByRole('dialog')).toBeVisible();
  await offline.keyboard.press('Escape');
  await expect(offline.getByRole('dialog')).toHaveCount(0);
  await expect(image).toBeFocused();
  await capture(offline, 'inline-figure-fa-desktop.png');

  await offline.goto(read(id, 'recovery'));
  await expect(content(offline)).toHaveAttribute('lang', 'fa');
  await setLanguage(offline, 'en');
  await expect(content(offline).getByRole('heading', { name: 'Recovery' })).toBeVisible();
  await expect(content(offline).locator('figure')).toHaveCount(0);
});

test.describe('390-pixel reader', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('bilingual anchors, direction, inner overflow, and mobile contents', async ({ page }) => {
    await page.goto('./');
    await addBook(page, process.env.TEST_BOOK!);
    await expect(card(page)).toHaveCount(1);
    await page.goto(read('durable-logs', 'log', 'boundary'));
    const paragraph = content(page).locator('#boundary');
    const code = content(page).locator('#example-code');
    const table = content(page).locator('#states');
    const footnote = content(page).locator('#note-1');
    for (const [index, anchor] of [paragraph, code, table, footnote].entries()) {
      if (anchor === footnote) await page.goto(read('durable-logs', 'log', 'note-1'));
      else await anchor.scrollIntoViewIfNeeded();
      await expect(anchor).toBeInViewport();
      await setLanguage(page, 'fa');
      await expect(anchor).toBeInViewport();
      await expect(content(page)).toHaveAttribute('dir', 'rtl');
      await expect(paragraph.locator('code')).toHaveText('fsync');
      await expect(code).toContainText('os.fsync(log_file.fileno())');
      expect(await code.evaluate((element) => getComputedStyle(element).direction)).toBe('ltr');
      expect(await hasHorizontalScroll(code)).toBe(true);
      expect(await hasHorizontalScroll(table)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= 391)).toBe(true);
      if (index === 0) await capture(page, 'reader-fa-mobile.png');
      await setLanguage(page, 'en');
      await expect(content(page)).toHaveAttribute('dir', 'ltr');
      await expect(anchor).toBeInViewport();
      if (index === 0) await capture(page, 'reader-en-mobile.png');
    }

    const languageButton = page.getByTestId('language-fa');
    await expect(languageButton).toHaveCSS('font-size', '14px');
    expect(await languageButton.evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    const toggle = page.getByTestId('contents-toggle');
    await toggle.press('Enter');
    await expect(page.getByRole('navigation').filter({ has: page.getByText('Durability boundaries', { exact: true }) })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Durability boundaries', exact: true })).toHaveCSS('font-size', '15px');
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
  });

  test('actual DDIA text, footnote, table and SQL remain readable at 390 pixels', async ({ page }) => {
    const packagePath = process.env.DDIA_PACKAGE;
    test.skip(!packagePath, 'Set DDIA_PACKAGE to a local DDIA package to run this check.');
    test.setTimeout(90_000);
    const manifest = readPackageManifest(packagePath!);
    expect(manifest.languages).toContain('fa');

    await page.goto('./');
    await addBook(page, packagePath!);
    await expect(card(page)).toHaveCount(1, { timeout: 45_000 });

    const paragraph = content(page).locator('#block-0d0cc276b5bd655c');
    await page.goto(read(manifest.id, 'ch06', 'block-0d0cc276b5bd655c'));
    await setLanguage(page, 'en');
    await expect(paragraph).toBeInViewport();
    await capture(page, 'ddia-reader-en-mobile.png');
    await setLanguage(page, 'fa');
    await expect(paragraph).toBeInViewport();
    if (manifest.translationStatus === 'partial') {
      await expect(page.getByText(/ترجمهٔ فارسی در حال تکمیل است/)).toBeVisible();
    }
    await expect(paragraph).toContainText(/\p{Script=Arabic}/u);
    await expect(paragraph).toContainText(/[a-zA-Z]/);
    await capture(page, 'ddia-reader-fa-mobile.png');
    await setLanguage(page, 'en');
    await expect(paragraph).toBeInViewport();

    await page.goto(read(manifest.id, 'ch06', 'block-914922cdf158a806'));
    const reference = content(page).locator('#block-914922cdf158a806 [data-type="noteref"]').first();
    await setLanguage(page, 'fa');
    const referencePath = (await reference.getAttribute('href'))!;
    const referenceId = decodeURIComponent(referencePath.split('/').at(-1)!);
    await reference.click();
    const footnote = content(page).locator(`[id=${JSON.stringify(referenceId)}]`);
    await expect(footnote).toBeInViewport();
    await setLanguage(page, 'en');
    await expect(footnote).toBeInViewport();
    await page.goBack();
    await expect(reference).toBeInViewport();

    await page.goto(read(manifest.id, 'ch01', 'tab_oltp_vs_olap'));
    const table = content(page).locator('#tab_oltp_vs_olap');
    await expect(table).toBeInViewport();
    await setLanguage(page, 'fa');
    await expect(table).toBeInViewport();
    await expect(table.locator('tbody')).toContainText(/\p{Script=Arabic}/u);
    await expect(table.locator('..')).toHaveCSS('overflow-x', 'auto');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= 391)).toBe(true);
    await capture(page, 'ddia-table-fa-mobile.png');
    await setLanguage(page, 'en');
    await expect(table).toBeInViewport();

    await page.goto(read(manifest.id, 'ch08'));
    const examples = content(page).locator('pre[id]');
    await expect(examples.first()).toBeAttached();
    const codeId = await examples.evaluateAll((nodes) => {
      const longestLine = (node: Element) => Math.max(...(node.textContent ?? '').split('\n').map((line) => line.length));
      return nodes.reduce((longest, node) => longestLine(node) > longestLine(longest) ? node : longest).id;
    });
    const code = content(page).locator(`[id=${JSON.stringify(codeId)}]`);
    await page.goto(read(manifest.id, 'ch08', codeId));
    await expect(code).toBeInViewport();
    const source = await code.textContent();
    expect(source).toMatch(/\b(SELECT|UPDATE|DELETE|INSERT|CREATE)\b/i);
    await setLanguage(page, 'fa');
    await expect(code).toBeInViewport();
    expect(await code.textContent()).toBe(source);
    expect(await code.evaluate((element) => getComputedStyle(element).direction)).toBe('ltr');
    expect(await hasHorizontalScroll(code)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= 391)).toBe(true);
    await capture(page, 'ddia-code-fa-mobile.png');
  });
});

test('production output contains the app shell and excludes book files', async () => {
  const files = readdirSync('dist', { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  const paths = files.map((entry) => join(entry.parentPath, entry.name));
  expect(paths).toContain('dist/index.html');
  expect(paths).toContain('dist/sw.js');
  expect(paths.some((path) => path.endsWith('.woff2'))).toBe(true);
  expect(paths.filter((path) => /\.(epub|zip|xhtml|opf|ncx|sqlite3)$/i.test(path) || /\/(private|books|chapters)\//.test(path))).toEqual([]);
});

test('the private DDIA package matches the EPUB and opens chapter six and its figure destinations', async ({ page, context }) => {
  const packagePath = process.env.DDIA_PACKAGE;
  test.skip(!packagePath, 'Set DDIA_PACKAGE to a local DDIA package to run this check.');
  test.setTimeout(90_000);
  const manifest = readPackageManifest(packagePath!);
  expect(manifest.readingOrder).toHaveLength(25);
  const chapter = manifest.readingOrder.find((section) => section.figures?.some((figure) => figure.id === 'fig_replication_read_your_writes'))!;
  expect(chapter.figures).toHaveLength(16);
  const figure = chapter.figures![2]!;
  expect(figure.id).toBe('fig_replication_read_your_writes');

  await page.goto('./');
  await addBook(page, packagePath!);
  await expect(card(page)).toHaveCount(1, { timeout: 45_000 });
  await waitForOfflineShell(page);
  await page.goto(read(manifest.id, chapter.id, figure.id));
  await setLanguage(page, 'en');
  const selected = content(page).locator(`#${figure.id}`);
  const figures = content(page).locator('figure');
  await expect(selected).toBeInViewport();
  await capture(page, 'ddia-reader-en-desktop.png');
  await page.reload();
  await expect(selected).toBeInViewport();
  await expect(figures).toHaveCount(16);
  expect(await figures.evaluateAll((nodes) => nodes.map((node) => node.id))).toEqual(chapter.figures!.map((entry) => entry.id));
  for (const [index, entry] of chapter.figures!.entries()) {
    await expect(figures.nth(index).locator('figcaption')).toContainText(entry.caption.en);
  }
  if (chapter.files.fa) await setLanguage(page, 'fa');
  await expect(selected).toBeInViewport();
  for (const [index, entry] of chapter.figures!.entries()) {
    await expect(figures.nth(index).locator('figcaption')).toContainText((chapter.files.fa && entry.caption.fa) || entry.caption.en);
  }
  await expect(page.getByTestId('chapter-figures')).toHaveCount(0);
  const image = selected.locator('img[data-zoom]');
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
  await image.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect.poll(() => page.getByRole('dialog').locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.getByRole('dialog').getByRole('button', { name: /افزایش بزرگ‌نمایی|increase zoom/i }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: /اندازهٔ پنجره|fit to window/i })).toHaveAttribute('aria-pressed', 'true');
  await capture(page, 'ddia-zoom-desktop.png');
  await page.keyboard.press('Escape');
  await expect(image).toBeFocused();
  await expect(selected).toBeInViewport();

  const language = chapter.files.fa ? 'fa' : 'en';
  await page.close();
  page = await context.newPage();
  await page.goto('./');
  await expect(card(page)).toHaveCount(1);
  await card(page).getByRole('link', { name: /ادامه/ }).click();
  await expect(content(page)).toHaveAttribute('lang', language);
  await expect(content(page).locator(`#${figure.id}`)).toBeInViewport();

  await page.goto(read(manifest.id, chapter.id));
  const chapterTarget = await followSectionLink(page, manifest, chapter.id, language);
  const index = manifest.readingOrder.find((section) => /^index$/i.test(section.title.en))!;
  expect(index).toBeDefined();
  await page.goto(read(manifest.id, index.id));
  const indexTarget = await followSectionLink(page, manifest, index.id, language);

  const currentIndex = manifest.readingOrder.indexOf(chapter);
  const unseen = manifest.readingOrder.slice(currentIndex + 1).find((section) =>
    section.id !== chapterTarget && section.id !== indexTarget && section.figures?.length)!;
  await page.close();
  await context.setOffline(true);
  const reopened = await context.newPage();
  await reopened.goto(read(manifest.id, unseen.id));
  const savedLanguage = unseen.files.fa && chapter.files.fa ? 'fa' : 'en';
  await expect(content(reopened)).toHaveAttribute('lang', savedLanguage);
  const languages = unseen.files.fa ? (['en', 'fa'] as const) : (['en'] as const);
  for (const language of languages) {
    await setLanguage(reopened, language);
    await expect(content(reopened).locator('figure')).toHaveCount(unseen.figures!.length);
    const first = content(reopened).locator('figure').first();
    await first.scrollIntoViewIfNeeded();
    const caption = unseen.figures![0].caption;
    await expect(first.locator('figcaption')).toContainText(caption[language] ?? caption.en);
    await expect.poll(() => first.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  }
});
