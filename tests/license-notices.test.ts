/** The license notices the build writes into the extension. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { licenseNotices } from '../scripts/license-notices';

describe('licenseNotices', () => {
  let root: string;
  /** Writes a file under the made-up project and gives its path as a module id. */
  const write = (path: string, text = '') => {
    const file = join(root, path);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, text);
    return file.replace(/\\/g, '/');
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'license-notices-'));
    write('LICENSE', 'Own license\r\n');
  });
  afterEach(() => rmSync(root, { recursive: true }));

  it('lists each library in the build once, with all its notices, after the own license', () => {
    // Arrange: two modules of one library, a scoped one, and code copied into src.
    write('node_modules/zed/LICENSE', 'Zed license');
    write('node_modules/zed/THIRD_PARTY_NOTICES', 'Older author');
    write('node_modules/@scope/lib/LICENSE.md', 'Scoped license');
    write('node_modules/unused/LICENSE', 'Unused license');
    write('src/copied/LICENSE', 'Copied license');
    const ids = [
      write('node_modules/zed/dist/a.js'),
      write('node_modules/zed/dist/b.js'),
      `${write('node_modules/@scope/lib/index.js')}?used`,
      write('src/copied/deep/code.js'),
      write('src/own.ts'),
    ];

    // Act
    const text = licenseNotices(ids, root);

    // Assert
    const order = [
      'Own license',
      'Scoped license',
      'Copied license',
      'Zed license',
      'Older author',
    ];
    const places = order.map((part) => text.indexOf(part));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places).not.toContain(-1);
    expect(text.split('Zed license')).toHaveLength(2);
    expect(text).toContain('\n@scope/lib\n');
    expect(text).not.toContain('Unused');
    expect(text).not.toContain('\r');
  });

  it('keeps only the part of Vite’s file that is about its own code', () => {
    write(
      'node_modules/vite/LICENSE.md',
      'Vite license\n\n# Licenses of bundled dependencies\n\nTools',
    );
    const text = licenseNotices(['\0vite/preload-helper.js', '/@crx/manifest'], root);
    expect(text).toContain('Vite license');
    expect(text).not.toContain('Tools');
  });

  it('stops the build for a library without a license file', () => {
    const id = write('node_modules/bare/index.js');
    expect(() => licenseNotices([id], root)).toThrow('bare is in the build, but has no license');
  });

  it('finds the tool that a generated module comes from, and stops for an unknown one', () => {
    write('node_modules/@scope/tool/LICENSE', 'Tool license');
    expect(licenseNotices(['\0@scope/tool/helper.js'], root)).toContain('Tool license');
    expect(() => licenseNotices(['\0mystery/helper.js'], root)).toThrow('mystery/helper.js');
    expect(() => licenseNotices(['\0mystery'], root)).toThrow('mystery');
  });

  it.runIf(process.platform === 'win32')('lists a library once for C: and c:', () => {
    write('node_modules/zed/LICENSE', 'Zed license');
    const id = write('node_modules/zed/index.js');
    const other = id.replace(/^[a-z]/i, (drive) =>
      drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase(),
    );
    expect(licenseNotices([id, other], root).split('Zed license')).toHaveLength(2);
  });

  it('has the license of the Snowball code that is copied into src', () => {
    const project = join(import.meta.dirname, '..');
    const folder = join(project, 'src', 'search', 'snowball');
    const code = readdirSync(folder).find((name) => name.endsWith('.js') || name.endsWith('.ts'));
    expect(licenseNotices([join(folder, code ?? '')], project)).toContain('Martin Porter');
  });
});
