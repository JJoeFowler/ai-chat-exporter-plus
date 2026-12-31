/**
 * Adds THIRD_PARTY_LICENSES.txt to the built extension: the license of this
 * project and of every library whose code is in the build. MIT and BSD ask for
 * their notice in every copy.
 *
 * The list comes from the modules the build really used, so a new dependency is
 * covered without anyone remembering to add it. One without a license file stops
 * the build.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Plugin } from 'vite';

export const NOTICES_FILE = 'THIRD_PARTY_LICENSES.txt';

const NOTICE_NAME = /^(?:licen[cs]e|copying|notice|third[-_]party[-_](?:licen[cs]es|notices))\b/i;

/** Vite's file also lists the licenses of its own tools, none of which are in the build. */
const VITE_OWN_PART_ENDS = /^#+ Licenses of bundled dependencies/m;

/** The license files in `dir`, by name. */
function noticeFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => NOTICE_NAME.test(name))
    .sort()
    .map((name) => join(dir, name));
}

/**
 * The folder whose license covers a module, or undefined when it is this
 * project's own. A library is in node_modules, or copied into src with its
 * license beside it.
 */
function licensedFolder(id: string, root: string): string | undefined {
  // Vite adds a few helpers of its own, which are in no file.
  if (id.startsWith('\0vite/')) return join(root, 'node_modules', 'vite');
  const file = id.replace(/[?#].*$/, '');
  if (!existsSync(file)) return undefined;
  const inPackage = /^.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+/.exec(file);
  if (inPackage) return inPackage[0];
  const source = join(root, 'src');
  for (let dir = dirname(file); join(dir).startsWith(source); dir = dirname(dir))
    if (noticeFiles(dir).length) return dir;
  return undefined;
}

/** The notices of everything in `moduleIds`, this project's own license first. */
export function licenseNotices(moduleIds: Iterable<string>, root: string): string {
  const folders = new Map<string, string>();
  for (const id of moduleIds) {
    const dir = licensedFolder(id, root);
    if (dir) folders.set(join(dir), basename(dir));
  }

  const sections = [...folders]
    .sort(([, a], [, b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([dir, name]) => {
      const files = noticeFiles(dir);
      if (!files.length)
        throw new Error(`${name} is in the build, but has no license file: ${dir}`);
      const texts = files.map((file) => readFileSync(file, 'utf8'));
      if (name === 'vite') texts[0] = texts[0]?.split(VITE_OWN_PART_ENDS)[0] ?? '';
      return { name, text: texts.join('\n\n') };
    });

  const own = {
    name: 'CodingCat AI Chat Exporter',
    text: readFileSync(join(root, 'LICENSE'), 'utf8'),
  };
  const line = '='.repeat(78);
  return [own, ...sections]
    .map(({ name, text }) => `${line}\n${name}\n${line}\n\n${text.replace(/\r\n/g, '\n').trim()}\n`)
    .join('\n');
}

/** The Vite plugin that writes the file into the build. */
export function licenseNoticesPlugin(root: string): Plugin {
  return {
    name: 'license-notices',
    apply: 'build',
    generateBundle(_options, bundle) {
      const ids = Object.values(bundle).flatMap((item) =>
        item.type === 'chunk' ? item.moduleIds : [],
      );
      this.emitFile({
        type: 'asset',
        fileName: NOTICES_FILE,
        source: licenseNotices(ids, root),
      });
    },
  };
}
