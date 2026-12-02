# Technical Reading Room

A reader for technical EPUB books with aligned English and Persian editions, a public library, and saved reading positions.

## Read online

Open a book from the shelf on your phone or desktop. The browser fetches each chapter when you open it. The application and previously opened chapters are available offline in the same browser. Original illustrations are displayed inline and can be enlarged. [Open Technical Reading Room](https://alinazariii.github.io/technical-reading-room/)

## Run locally

Use Node.js 22.12 or later and Python 3.9 or later.

```sh
npm ci
npm run dev
```

Use a production preview to exercise the service worker at the same base path as the deployment.

```sh
PAGES_BASE=/technical-reading-room/ npm run build:pages
PAGES_BASE=/technical-reading-room/ npm run preview -- --host 127.0.0.1
```

Open the URL printed by Vite. The production preview includes the public library. A shell-only build with `npm run build` offers a local book picker for testing packages. IndexedDB stores reading positions and any imported local books. The service worker caches the application shell. The reader caches public files as it opens them.

## Prepare another book

Keep source EPUB files, translation work files, ZIP packages, and private links outside Git working directories. Keep the same book ID and increment the content version when updating an existing book.

The following example builds a fully bilingual, self-authored book with a table, code, and cross-references. It exercises the same pipeline as a personal EPUB.

```sh
book_dir="$(mktemp -d)"
python3 tests/create_fixture.py --out "$book_dir/demo.epub"
python3 tools/books.py prepare --epub "$book_dir/demo.epub" --id reading-room-demo --work "$book_dir/prepared"
python3 tests/translate_fixture.py --units "$book_dir/prepared/units.json" --out "$book_dir/fa.json"
python3 tools/books.py translate --book "$book_dir/prepared" --to fa --input "$book_dir/fa.json"
python3 tools/books.py validate --book "$book_dir/prepared" --epub "$book_dir/demo.epub"
python3 tools/books.py pack --book "$book_dir/prepared" --out "$book_dir/reading-room-demo.book.zip"
```

The EPUB spine determines the reading sequence. EPUB navigation or NCX supplies the nested table of contents. The package manifest tracks the book ID, version, chapter files, and link targets. Illustrations and captions are part of the chapter HTML.

### Translate and review

For an English EPUB, prepare it using the actual source path and book ID. To translate locally, install Ollama and an appropriate model. Translation uses the local loopback endpoint and saves completed units to `translation-fa.sqlite3`.

```sh
python3 tools/books.py translate --book "$book_dir/prepared" --to fa --model qwen3.5:9b --resume
```

With `--resume`, accepted units with unchanged source text are reused. `--jobs` controls concurrent requests to a local Ollama server configured to handle them. The translation keeps technical terms such as `idempotency` in English. The editable terminology list lives in `tools/glossary.json`.

To apply reviewed text, create a JSON map from the unit IDs in `units.json` to Persian values and run `translate --input`. Preserve every original `[[O…]]`, `[[C…]]`, and `[[X…]]` marker. They represent inline structure and source text that stays verbatim. The `validation.json` report counts translated, reviewed, protected, and pending units.

To build a labeled Persian preview, use the saved checkpoint with these commands. Pending passages appear in English.

```sh
python3 tools/books.py translate --book "$book_dir/prepared" --to fa --render-only --allow-incomplete
python3 tools/books.py validate --book "$book_dir/prepared" --allow-incomplete
python3 tools/books.py pack --book "$book_dir/prepared" --out "$book_dir/preview.book.zip" --allow-incomplete
```

## GitHub Pages deployment

This public repository contains the application source in `src/` and the exported library in `books/`. Each push to `main` builds and validates the static site, then publishes `dist/` to GitHub Pages. The workflow can also be run manually from the Actions tab. [Deployment workflow](.github/workflows/pages.yml)

### Publish a book as static files

Export the package into `books/` and validate the production build.

```sh
python3 tools/export_public_book.py --package "$book_dir/reading-room-demo.book.zip" --out books
PAGES_BASE=/technical-reading-room/ npm run build:pages
```

The exporter writes a slim shelf catalog and a versioned directory of chapter files, a manifest, and images. The browser fetches the catalog on the shelf and reads the full manifest once you open the book. Each chapter has a separate address inside the versioned directory.

Commit the catalog and versioned files under `books/` and push them to `main` to publish. These files are publicly readable.

## Tests

```sh
npx playwright install chromium
npm test
```

The tests exercise EPUB package creation, Persian chapter navigation, and on-demand and offline reading with a generated public-book fixture. Persian text uses Vazirmatn. For English text, the reader uses OpenAI Sans if it is installed on the reader's device and otherwise loads Inter. Vazirmatn and Inter are bundled with their licenses in `public/fonts/`.
