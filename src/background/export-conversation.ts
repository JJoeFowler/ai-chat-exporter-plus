import type { Attachment, Conversation } from '../model/conversation';
import { obsidianUri } from '../obsidian/vault';
import { localDateTime } from '../util/dates';
import { exportsAsZip, obsidianMode, type Settings } from '../shared/settings';
import { exportedMessages } from './conversation-export';
import { DownloadsSink } from '../sinks/downloads-sink';
import type { ZipArchive } from '../sinks/offscreen-sinks';
import { FolderSink, ZipSink, type ZipTarget } from '../sinks/offscreen-sinks';
import { downloadWithRetry, removeDownloaded } from './downloader';
import { describeFailure, renderLabels } from './labels';
import { fixRecompressedNames } from '../util/image-type';
import { hasPictureAccess } from '../shared/optional-hosts';
import { t } from '../shared/i18n';
import {
  createBlobUrl,
  createDocxUrl,
  offscreenFiles,
  revokeBlobUrl,
  sniffImageType,
} from './offscreen-client';
import type { ExportRecord, RecordDestination, Registry } from './registry';
import { ObsidianRestSink } from '../sinks/obsidian-rest-sink';
import { obsidianRest, vaultRules } from './vault';
import { writeConversation, type WritableSink, type WriteOutcome } from './write-conversation';

/**
 * Restricted pictures (ChatGPT's search pictures that the chat page could not
 * read) can only be fetched here once images.openai.com is allowed. Without
 * that, each is marked unavailable with a reason that says how to allow it,
 * rather than failing later as a network error.
 */
async function withoutPictureAccess(conversation: Conversation): Promise<void> {
  const restricted = [...conversation.messages, ...conversation.branches.flatMap((b) => b.messages)]
    .flatMap((m) => m.attachments)
    .filter((a) => a.source?.kind === 'url' && a.source.restricted);
  if (!restricted.length) return;
  const allowed = await hasPictureAccess().catch(() => true);
  if (allowed) return;
  for (const a of restricted) {
    a.source = null;
    a.note = 'unavailable';
    a.unavailableReason = t('failPictureAccess');
  }
}

export function recordDestination(settings: Settings, zip: boolean): RecordDestination {
  return zip ? 'zip' : settings.destination;
}

export function zipTarget(settings: Settings, root: string[]): ZipTarget {
  const overwrite = settings.onFolderExists === 'overwrite';
  return settings.destination === 'folder'
    ? { kind: 'folder', overwrite }
    : {
        kind: 'downloads',
        root,
        conflictAction: overwrite ? 'overwrite' : 'uniquify',
        download: (request) => downloadWithRetry(request),
      };
}

/**
 * The sink for the current settings. With `archive`, the conversation goes into
 * a bulk export's shared archive instead of an archive of its own.
 */
export function sinkFactory(
  settings: Settings,
  registry: Registry,
  archive?: ZipArchive,
  zip = false,
): (root: string[]) => WritableSink {
  const overwrite = settings.onFolderExists === 'overwrite';
  return (root) => {
    if (archive) return new ZipSink(archive);
    if (zip) return new ZipSink(offscreenFiles, zipTarget(settings, root));
    if (settings.destination === 'folder') return new FolderSink(offscreenFiles, overwrite);
    if (settings.destination === 'obsidian') return new ObsidianRestSink(obsidianRest(settings));
    return new DownloadsSink(
      {
        download: (request) => downloadWithRetry(request),
        createBlobUrl,
        createDocxUrl,
        revokeBlobUrl,
        reserveFolder: (path, reuse) => registry.reserveFolder(path, reuse),
        removeDownloaded,
      },
      { root, conflictAction: overwrite ? 'overwrite' : 'uniquify' },
    );
  };
}

/**
 * Writes one conversation and records it in the export registry. In overwrite
 * mode, a conversation exported before to the same kind of destination goes back
 * into its recorded folder, even if its title or the date format changed.
 */
export interface ExportOptions {
  /** Folders inside the export root, e.g. a project's `chats/`. */
  parents?: string[];
  /** Registry key when it is not the conversation id: a chat saved with its project. */
  recordId?: string;
  /**
   * The chat list's update time, recorded instead of the conversation's: "skip
   * unchanged" compares with the list, and ChatGPT's two times differ by seconds.
   */
  listUpdatedAt?: string | null;
  /** A new link for a file whose link was refused (see WriteContext). */
  refreshLink?: (attachment: Attachment) => Promise<string | null>;
  /** Progress of the chat's files (see WriteContext). */
  onFileDone?: (done: number, total: number) => void;
}

export async function exportConversation(
  conversation: Conversation,
  settings: Settings,
  registry: Registry,
  archive?: ZipArchive,
  options: ExportOptions = {},
): Promise<WriteOutcome> {
  const now = new Date();
  const hasFiles = exportedMessages(conversation, settings).some((m) => m.attachments.length > 0);
  // One chat into Downloads: an archive of its own when it has files to save.
  const zip = !archive && exportsAsZip(settings, { bulk: false, hasFiles });
  // Before the files are planned, so the note links to the corrected names.
  if (settings.saveAttachments) {
    // A folder or a ZIP is written from the offscreen document, which keeps the file
    // it reads here; Downloads fetches by itself, so only the first bytes are read.
    const keep = Boolean(archive) || zip || settings.destination === 'folder';
    await withoutPictureAccess(conversation);
    await fixRecompressedNames(
      conversation,
      (url, restricted) => sniffImageType(url, keep, restricted),
      (refusal) => t(refusal === 'too-large' ? 'failPictureTooLarge' : 'failNotPicture'),
    );
  }
  const destination = archive ? 'zip' : recordDestination(settings, zip);
  const recordId = options.recordId ?? conversation.id;
  // Chosen messages are a copy beside the chat's export: not recorded, nothing reused.
  const chosen = Boolean(conversation.selection);
  const previous = chosen ? undefined : await registry.record(conversation.platform, recordId);
  const reuse = reusedFolder(settings, destination, previous);
  // Read for each chat: the user may change the vault's settings during a long export.
  const vault = obsidianMode(settings) && !archive ? await vaultRules(settings) : undefined;
  // Writing into the earlier folder means replacing what is there, whatever the setting.
  // Chosen messages never replace the chat's note, not even in a vault.
  const effective: Settings = reuse
    ? { ...settings, onFolderExists: 'overwrite' }
    : chosen
      ? { ...settings, onFolderExists: 'copy' }
      : settings;

  const outcome = await writeConversation(
    conversation,
    effective,
    {
      now,
      labels: renderLabels(conversation.platform),
      describeFailure,
      ...(vault ? { vault } : {}),
      ...(options.parents ? { parents: options.parents } : {}),
      ...(reuse ? { folderOverride: reuse } : {}),
      ...(reuse && previous?.files ? { previousFiles: previous.files } : {}),
      ...(options.refreshLink ? { refreshLink: options.refreshLink } : {}),
      ...(options.onFileDone ? { onFileDone: options.onFileDone } : {}),
    },
    sinkFactory(effective, registry, archive, zip),
  );

  // The note opens in Obsidian from the result.
  if (vault && outcome.location.kind === 'folder') {
    outcome.location = {
      ...outcome.location,
      obsidian: obsidianUri(vault.name, outcome.markdownPath),
    };
  }
  if (chosen) return outcome;
  await registry.remember(conversation.platform, recordId, {
    updatedAt: options.listUpdatedAt ?? conversation.updatedAt,
    exportedAt: now.toISOString(),
    destination,
    folder: outcome.plan.folderPath,
    ...(outcome.missingFiles ? { missingFiles: outcome.missingFiles } : {}),
    ...(conversation.incomplete ? { incomplete: true } : {}),
    ...(destination !== 'zip' && outcome.writtenFiles.length
      ? { files: outcome.writtenFiles }
      : {}),
  });
  return outcome;
}

/**
 * The recorded folder to write into again, or null for a new one. It is reused
 * in "overwrite" mode, and also when the earlier export missed files: that
 * folder is completed instead of left half-done next to a `(2)` copy. Never for
 * a ZIP, which keeps no folder.
 */
export function reusedFolder(
  settings: Settings,
  destination: RecordDestination,
  previous: ExportRecord | undefined,
): string | null {
  if (!previous || destination === 'zip' || previous.destination !== destination) return null;
  return settings.onFolderExists === 'overwrite' || previous.missingFiles || previous.incomplete
    ? previous.folder
    : null;
}

/** Name of a bulk export's archive, e.g. `Claude - 2026-10-13 15-40.zip`. */
export function bulkArchiveName(platformLabel: string, now: Date, timeZone?: string): string {
  return `${platformLabel} - ${localDateTime(now, timeZone).replace(':', '-')}.zip`;
}
