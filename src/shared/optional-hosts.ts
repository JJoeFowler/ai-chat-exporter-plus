// With its extension: src/manifest.ts imports this file, and Vite loads that one outside the bundler.
import type { Platform } from './platform.ts';

/**
 * Platforms whose sites the extension reads only after the user allows it
 * (`optional_host_permissions`). A platform added after the first release goes
 * here: a new required host would make Chrome turn the extension off for
 * everyone who has it until they accept the new access. Each has every host it
 * reads, its file hosts included.
 */
export const OPTIONAL_HOSTS: Partial<Record<Platform, readonly string[]>> = {
  deepseek: ['https://chat.deepseek.com/*', 'https://files.deepseeksvc.com/*'],
  qwen: ['https://chat.qwen.ai/*', 'https://cdn.qwenlm.ai/*'],
};

/**
 * Where ChatGPT keeps its copies of the pictures an image search put in a reply.
 * Optional for the same reason as the platforms above: a required host added in
 * an update would turn the extension off until each user accepts it. Asked for
 * from the options page. Without it a picture is still saved whenever
 * images.openai.com lets the chat page read it (adapters/chatgpt/adapter.ts);
 * when it does not, every destination needs this host, Downloads included,
 * since an export with files into Downloads is a ZIP built in the background.
 */
export const PICTURE_HOSTS: readonly string[] = ['https://images.openai.com/*'];

/** Whether the extension may fetch ChatGPT's search pictures from images.openai.com. */
export async function hasPictureAccess(): Promise<boolean> {
  return chrome.permissions.contains({ origins: [...PICTURE_HOSTS] });
}

/** Asks for images.openai.com. Chrome shows its dialog only from a click on an extension page. */
export async function requestPictureAccess(): Promise<boolean> {
  return chrome.permissions.request({ origins: [...PICTURE_HOSTS] });
}

/**
 * Where Obsidian's Local REST API plugin listens: this computer, on any port (a
 * match pattern has none). Asked for from the options page, for the address typed there.
 */
export const OBSIDIAN_HOSTS: readonly string[] = [
  'https://127.0.0.1/*',
  'http://127.0.0.1/*',
  'https://localhost/*',
  'http://localhost/*',
];

/** Hosts the user may still have to allow for the platform; empty when it needs none. */
export function optionalHosts(platform: Platform): readonly string[] {
  return OPTIONAL_HOSTS[platform] ?? [];
}

/** Whether the extension may read the platform's sites. */
export async function hasPlatformAccess(platform: Platform): Promise<boolean> {
  const origins = optionalHosts(platform);
  if (origins.length === 0) return true;
  return chrome.permissions.contains({ origins: [...origins] });
}

/**
 * Asks the user for the platform's sites. Chrome shows its dialog only from a
 * click on an extension page; the service worker cannot ask.
 */
export async function requestPlatformAccess(platform: Platform): Promise<boolean> {
  const origins = optionalHosts(platform);
  if (origins.length === 0) return true;
  return chrome.permissions.request({ origins: [...origins] });
}
