import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup() {
  const root = mkdtempSync(join(tmpdir(), 'technical-reading-room-'));
  const epub = join(root, 'durable-logs.epub');
  const python = (script: string, ...args: string[]) => {
    execFileSync('python3', [script, ...args], { stdio: 'inherit' });
  };

  try {
    python('tests/create_fixture.py', '--out', epub);
    const cases = [
      { id: 'durable-logs', version: '1', figures: false, env: 'TEST_BOOK' },
      { id: 'durable-logs', version: '2', figures: false, env: 'TEST_BOOK_UPDATE' },
      { id: 'durable-logs-illustrated', version: '1', figures: true, env: 'TEST_BOOK_ILLUSTRATED' },
    ];

    for (const { id, version, figures, env } of cases) {
      const work = join(root, `${id}-${version}`);
      const translation = join(root, `${id}-${version}.json`);
      const packagePath = join(root, `${id}-${version}.book.zip`);
      const flags = figures ? ['--chapter-figures'] : [];
      python('tools/books.py', 'prepare', '--epub', epub, '--id', id, '--work', work, '--content-version', version, ...flags);
      python('tests/translate_fixture.py', '--units', join(work, 'units.json'), '--out', translation);
      python('tools/books.py', 'translate', '--book', work, '--to', 'fa', '--input', translation);
      python('tools/books.py', 'validate', '--book', work);
      python('tools/books.py', 'pack', '--book', work, '--out', packagePath);
      process.env[env] = packagePath;
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }

  return () => rmSync(root, { recursive: true, force: true });
}
