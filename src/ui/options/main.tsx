import { render, type ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../../shared/i18n';
import { errorMessage } from '../../shared/logger';
import { send } from '../../shared/messages';
import { loadSettings, obsidianMode, saveSettings, type Settings } from '../../shared/settings';
import {
  canUseFolders,
  folderAccess,
  loadFolderHandle,
  requestFolderAccess,
  saveFolderHandle,
  type FolderAccess,
} from '../../sinks/folder-handle';
import { originPattern } from '../../obsidian/rest';
import { parseVaultRules, type VaultRules } from '../../obsidian/vault';
import { errorText } from '../../shared/error-text';
import { hasPictureAccess, requestPictureAccess } from '../../shared/optional-hosts';
import { openShortcutSettings, useShortcut } from '../common';
import '../styles.css';
import './options.css';

type BooleanKey = {
  [K in keyof Settings]: Settings[K] extends boolean ? K : never;
}[keyof Settings];

function Check(props: {
  settings: Settings;
  name: BooleanKey;
  label: string;
  hint?: string;
  update: (patch: Partial<Settings>) => void;
}) {
  return (
    <label class="check">
      <input
        type="checkbox"
        checked={props.settings[props.name]}
        onChange={(e) => props.update({ [props.name]: e.currentTarget.checked })}
      />
      <span>
        {props.label}
        {props.hint && <small class="hint">{props.hint}</small>}
      </span>
    </label>
  );
}

function Select<
  K extends
    | 'toolCallDetail'
    | 'claudeBranches'
    | 'artifactVersions'
    | 'drawingColors'
    | 'onFolderExists'
    | 'writeReport',
>(props: {
  settings: Settings;
  name: K;
  label: string;
  options: [Settings[K], string][];
  disabled?: boolean;
  update: (patch: Partial<Settings>) => void;
}) {
  return (
    <label class="field">
      <span>{props.label}</span>
      <select
        value={props.settings[props.name]}
        disabled={props.disabled}
        onChange={(e) => props.update({ [props.name]: e.currentTarget.value })}
      >
        {props.options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

interface FolderState {
  name: string | null;
  access: FolderAccess;
  error?: string;
}

async function readFolder(): Promise<FolderState> {
  const handle = await loadFolderHandle();
  return { name: handle?.name ?? null, access: await folderAccess(handle) };
}

/** The folder for the `folder` destination: picked once, kept in IndexedDB. */
function FolderPicker({ onChosen, onChanged }: { onChosen: () => void; onChanged: () => void }) {
  const [folder, setFolder] = useState<FolderState | null>(null);
  const reload = () => void readFolder().then(setFolder, () => setFolder(null));
  useEffect(reload, []);

  const choose = async () => {
    try {
      const handle = await window.showDirectoryPicker({
        id: 'export-folder',
        mode: 'readwrite',
        startIn: 'documents',
      });
      await saveFolderHandle(handle);
      onChosen();
      onChanged();
      reload();
    } catch (error) {
      // The user closed the picker.
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setFolder((current) => ({
        name: current?.name ?? null,
        access: current?.access ?? 'not-chosen',
        error: t('optionsFolderError', errorMessage(error)),
      }));
    }
  };

  const grant = async () => {
    await requestFolderAccess(await loadFolderHandle()).catch(() => undefined);
    onChanged();
    reload();
  };

  if (!folder) return null;
  return (
    <div class="folder">
      <p>{folder.name ? t('optionsFolderChosen', folder.name) : t('optionsFolderNotChosen')}</p>
      {folder.access === 'prompt' && (
        <p class="warn">
          {t('optionsFolderNeedsAccess')}{' '}
          <button type="button" class="link" onClick={() => void grant()}>
            {t('optionsGrantAccess')}
          </button>
        </p>
      )}
      {folder.access === 'denied' && <p class="warn">{t('optionsFolderDenied')}</p>}
      {folder.error && <p class="error">{folder.error}</p>}
      <p>
        <button type="button" onClick={() => void choose()}>
          {folder.name ? t('optionsChangeFolder') : t('optionsChooseFolder')}
        </button>
      </p>
      <small class="hint">{t('optionsFolderPickerHint')}</small>
    </div>
  );
}

/** How many conversations the export registry remembers, and a button to forget them. */
function RegistryControl() {
  const [count, setCount] = useState<number | null>(null);
  const reload = () =>
    void send('background', 'registry:count', {}).then(
      ({ count }) => setCount(count),
      () => setCount(null),
    );
  useEffect(reload, []);
  return (
    <div class="field">
      <p>
        {count === null ? t('optionsRegistry') : t('optionsRegistryCount', String(count))}{' '}
        <button
          type="button"
          disabled={!count}
          onClick={() => {
            if (!confirm(t('optionsRegistryConfirm'))) return;
            void send('background', 'registry:clear', {}).then(reload);
          }}
        >
          {t('optionsRegistryClear')}
        </button>
      </p>
      <small class="hint">{t('optionsRegistryHint')}</small>
    </div>
  );
}

/** The chosen folder as a vault: null when it has no `.obsidian` or cannot be read yet. */
async function readVault(): Promise<VaultRules | null> {
  const handle = await loadFolderHandle();
  if (!handle || (await folderAccess(handle)) !== 'granted') return null;
  const config = await handle.getDirectoryHandle('.obsidian').catch(() => null);
  if (!config) return null;
  const file = await config.getFileHandle('app.json').catch(() => null);
  return parseVaultRules(handle.name, file ? await (await file.getFile()).text() : null);
}

/** Where the vault's rules put a chat's files, in words. */
function attachmentsText(rules: VaultRules): string {
  const place = rules.attachments;
  if (place.kind === 'beside') return t('optionsVaultFilesBeside');
  if (place.kind === 'beside-sub') return t('optionsVaultFilesBesideSub', place.dir);
  if (place.kind === 'shared') return t('optionsVaultFilesShared', place.dir);
  return t('optionsVaultFilesChat');
}

/** Writing for Obsidian: only with the chosen folder, which should be the vault's root. */
function ObsidianOptions({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const [vault, setVault] = useState<VaultRules | null | undefined>(undefined);
  useEffect(() => {
    const check = () => void readVault().then(setVault, () => setVault(null));
    check();
    // The user may change the vault's settings in Obsidian and come back.
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, []);
  return (
    <div class="obsidian">
      <Check
        settings={settings}
        update={update}
        name="obsidian"
        label={t('optionsObsidian')}
        hint={t('optionsObsidianHint')}
      />
      {settings.obsidian && vault === null && <p class="warn">{t('optionsVaultMissing')}</p>}
      {settings.obsidian && (
        <label class="field">
          <span>{t('optionsObsidianFolder')}</span>
          <input
            type="text"
            value={settings.obsidianFolder}
            placeholder="AI Chats"
            onChange={(e) => update({ obsidianFolder: e.currentTarget.value })}
          />
          <small class="hint">{t('optionsObsidianFolderHint')}</small>
        </label>
      )}
      {settings.obsidian && vault && (
        <p class="hint">
          {t('optionsVaultRules', vault.name)} {attachmentsText(vault)}{' '}
          {vault.wiki ? t('optionsVaultWikilinks') : t('optionsVaultMarkdownLinks')}
        </p>
      )}
    </div>
  );
}

type Connection =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'ok'; config: boolean }
  | { state: 'error'; message: string };

/**
 * Obsidian through its Local REST API plugin: the address and key, a check that
 * also asks Chrome for access to the address, and the vault's attachment folder
 * and link style for when the plugin keeps the vault's settings closed.
 */
function ObsidianRestOptions({
  settings,
  update,
}: {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
}) {
  const [connection, setConnection] = useState<Connection>({ state: 'idle' });
  const check = async () => {
    setConnection({ state: 'checking' });
    const pattern = originPattern(settings.obsidianUrl);
    // From the click: Chrome asks only from a user's action.
    const allowed = pattern
      ? await chrome.permissions.request({ origins: [pattern] }).catch(() => false)
      : false;
    if (!allowed) {
      setConnection({ state: 'error', message: t('optionsObsidianNoAccess') });
      return;
    }
    try {
      const { config } = await send('background', 'obsidian:check', {});
      setConnection({ state: 'ok', config });
    } catch (error) {
      setConnection({ state: 'error', message: errorText(error) });
    }
  };
  return (
    <div class="obsidian">
      <p class="hint">{t('optionsObsidianSteps')}</p>
      <label class="field">
        <span>{t('optionsObsidianUrl')}</span>
        <input
          type="url"
          value={settings.obsidianUrl}
          placeholder="https://127.0.0.1:27124"
          onChange={(e) => update({ obsidianUrl: e.currentTarget.value })}
        />
        <small class="hint">{t('optionsObsidianUrlHint')}</small>
      </label>
      <label class="field">
        <span>{t('optionsObsidianKey')}</span>
        <input
          type="password"
          autocomplete="off"
          value={settings.obsidianKey}
          onChange={(e) => update({ obsidianKey: e.currentTarget.value.trim() })}
        />
        <small class="hint">{t('optionsObsidianKeyHint')}</small>
      </label>
      <p>
        <button
          type="button"
          disabled={connection.state === 'checking'}
          onClick={() => void check()}
        >
          {t('optionsObsidianCheck')}
        </button>
      </p>
      {connection.state === 'ok' && (
        <p class="ok">{t(connection.config ? 'optionsObsidianOkConfig' : 'optionsObsidianOk')}</p>
      )}
      {connection.state === 'error' && <p class="error">{connection.message}</p>}
      <label class="field">
        <span>{t('optionsObsidianFolder')}</span>
        <input
          type="text"
          value={settings.obsidianFolder}
          placeholder="AI Chats"
          onChange={(e) => update({ obsidianFolder: e.currentTarget.value })}
        />
        <small class="hint">{t('optionsObsidianFolderHint')}</small>
      </label>
      {!(connection.state === 'ok' && connection.config) && (
        <>
          <label class="field">
            <span>{t('optionsObsidianAttachments')}</span>
            <input
              type="text"
              value={settings.obsidianAttachments}
              placeholder="Attachments"
              onChange={(e) => update({ obsidianAttachments: e.currentTarget.value })}
            />
            <small class="hint">{t('optionsObsidianAttachmentsHint')}</small>
          </label>
          <Check
            settings={settings}
            update={update}
            name="obsidianMarkdownLinks"
            label={t('optionsObsidianMarkdownLinks')}
          />
        </>
      )}
    </div>
  );
}

/**
 * Access to images.openai.com, where ChatGPT keeps the pictures an image search
 * put in a reply. It is an optional host (shared/optional-hosts.ts), so an update
 * never turns the extension off for it; it is asked for here because Chrome
 * shows its dialog only from a click on an extension page.
 */
function ChatgptPictureAccess() {
  const [access, setAccess] = useState<
    'unknown' | 'checking' | 'allowed' | 'not-allowed' | 'refused'
  >('unknown');
  useEffect(() => {
    // Checked again whenever any permission changes, so a revocation in the browser shows here.
    const check = () =>
      void hasPictureAccess().then(
        (allowed) => setAccess(allowed ? 'allowed' : 'not-allowed'),
        () => setAccess('not-allowed'),
      );
    check();
    chrome.permissions.onAdded.addListener(check);
    chrome.permissions.onRemoved.addListener(check);
    return () => {
      chrome.permissions.onAdded.removeListener(check);
      chrome.permissions.onRemoved.removeListener(check);
    };
  }, []);
  const allow = async () => {
    setAccess('checking');
    const allowed = await requestPictureAccess().catch(() => false);
    setAccess(allowed ? 'allowed' : 'refused');
  };
  return (
    <div class="field">
      <span>{t('optionsChatgptPictures')}</span>
      {access === 'allowed' ? (
        <p class="ok">{t('optionsChatgptPicturesAllowed')}</p>
      ) : (
        <p>
          <button
            type="button"
            disabled={access === 'unknown' || access === 'checking'}
            onClick={() => void allow()}
          >
            {t('optionsChatgptPicturesAllow')}
          </button>
        </p>
      )}
      {access === 'refused' && <p class="error">{t('optionsChatgptPicturesRefused')}</p>}
      <small class="hint">{t('optionsChatgptPicturesHint')}</small>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ComponentChildren }) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Options() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saved, setSaved] = useState(false);
  // A new folder or new access: the Obsidian part checks the folder again.
  const [folderVersion, setFolderVersion] = useState(0);
  const savedTimer = useRef<ReturnType<typeof setTimeout>>();
  const shortcut = useShortcut();

  useEffect(() => {
    document.title = t('optionsTitle');
    void loadSettings().then(setSettings);
  }, []);

  const update = (patch: Partial<Settings>) => {
    void saveSettings(patch).then((next) => {
      setSettings(next);
      setSaved(true);
      clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaved(false), 1500);
    });
  };

  if (!settings) return null;
  const common = { settings, update };

  return (
    <main>
      <h1>{t('optionsTitle')}</h1>

      <Section title={t('optionsSectionSaving')}>
        <fieldset class="choice">
          <legend>{t('optionsDestination')}</legend>
          <label class="check">
            <input
              type="radio"
              name="destination"
              checked={settings.destination === 'downloads'}
              onChange={() => update({ destination: 'downloads' })}
            />
            <span>{t('optionsDestinationDownloads')}</span>
          </label>
          <label class="check">
            <input
              type="radio"
              name="destination"
              checked={settings.destination === 'folder'}
              // Still shown as chosen when the browser lost the API, so it can be switched off.
              disabled={!canUseFolders() && settings.destination !== 'folder'}
              onChange={() => update({ destination: 'folder' })}
            />
            <span>
              {t('optionsDestinationFolder')}
              <small class="hint">{t('optionsDestinationFolderHint')}</small>
            </span>
          </label>
          <label class="check">
            <input
              type="radio"
              name="destination"
              checked={settings.destination === 'obsidian'}
              onChange={() => update({ destination: 'obsidian' })}
            />
            <span>
              {t('optionsDestinationObsidian')}
              <small class="hint">{t('optionsDestinationObsidianHint')}</small>
            </span>
          </label>
        </fieldset>
        {!canUseFolders() && (
          <p class="warn">
            {t('optionsFolderUnsupported')}
            {'brave' in navigator && <> {t('optionsFolderBrave')}</>}
          </p>
        )}
        {settings.destination === 'obsidian' ? (
          <ObsidianRestOptions {...common} />
        ) : settings.destination === 'folder' && canUseFolders() ? (
          <>
            <FolderPicker
              onChosen={() => update({ destination: 'folder' })}
              onChanged={() => setFolderVersion((v) => v + 1)}
            />
            <ObsidianOptions key={folderVersion} {...common} />
          </>
        ) : (
          <label class="field">
            <span>{t('optionsRootFolder')}</span>
            <input
              type="text"
              value={settings.rootFolder}
              placeholder="AI Chats"
              onChange={(e) => update({ rootFolder: e.currentTarget.value })}
            />
            <small class="hint">{t('optionsRootFolderHint')}</small>
          </label>
        )}
        <Check
          {...common}
          name="includePlatformInFolderName"
          label={t('optionsIncludePlatform')}
          hint={t('optionsIncludePlatformHint')}
        />
      </Section>

      <Section title={t('optionsSectionContent')}>
        <Select
          {...common}
          name="artifactVersions"
          label={t('optionsArtifactVersions')}
          disabled={!settings.saveAttachments}
          options={[
            ['latest', t('optionsArtifactVersionsLatest')],
            ['all', t('optionsArtifactVersionsAll')],
          ]}
        />
        <Check {...common} name="saveThinking" label={t('optionsSaveThinking')} />
        <Check
          {...common}
          name="saveToolCalls"
          label={t('optionsSaveToolCalls')}
          hint={t('optionsSaveToolCallsHint')}
        />
        <Select
          {...common}
          name="toolCallDetail"
          label={t('optionsToolCallDetail')}
          disabled={!settings.saveToolCalls}
          options={[
            ['compact', t('optionsToolCallDetailCompact')],
            ['full', t('optionsToolCallDetailFull')],
          ]}
        />
        <Select
          {...common}
          name="claudeBranches"
          label={t('optionsClaudeBranches')}
          options={[
            ['active', t('optionsClaudeBranchesActive')],
            ['all', t('optionsClaudeBranchesAll')],
          ]}
        />
        <Select
          {...common}
          name="drawingColors"
          label={t('optionsDrawingColors')}
          options={[
            ['chat', t('optionsDrawingColorsChat')],
            ['light', t('optionsDrawingColorsLight')],
            ['dark', t('optionsDrawingColorsDark')],
          ]}
        />
        <ChatgptPictureAccess />
      </Section>

      <Section title={t('optionsSectionBulk')}>
        <Select
          {...common}
          name="onFolderExists"
          label={t('optionsFolderExists')}
          // In a vault each chat keeps one note, which a later save updates.
          disabled={obsidianMode(settings)}
          options={[
            ['copy', t('optionsFolderExistsCopy')],
            ['overwrite', t('optionsFolderExistsOverwrite')],
          ]}
        />
        <Check
          {...common}
          name="skipUnchanged"
          label={t('optionsSkipUnchanged')}
          hint={t('optionsSkipUnchangedHint')}
        />
        <label class="field">
          <span>{t('optionsDelay')}</span>
          <input
            type="number"
            min={0}
            step={100}
            value={settings.delayBetweenChatsMs}
            onChange={(e) => {
              const value = Number(e.currentTarget.value);
              if (Number.isFinite(value) && value >= 0) update({ delayBetweenChatsMs: value });
            }}
          />
          <small class="hint">{t('optionsDelayHint')}</small>
        </label>
        <Select
          {...common}
          name="writeReport"
          label={t('optionsReport')}
          options={[
            ['on-errors', t('optionsReportOnErrors')],
            ['always', t('optionsReportAlways')],
            ['never', t('optionsReportNever')],
          ]}
        />
        <RegistryControl />
      </Section>

      <Section title={t('optionsSectionShortcut')}>
        <p>
          {shortcut === undefined
            ? ''
            : shortcut
              ? t('optionsShortcutCurrent', shortcut)
              : t('popupShortcutNotSet')}
        </p>
        <p>
          <button type="button" onClick={openShortcutSettings}>
            {t('optionsShortcutChange')}
          </button>
        </p>
        <Check {...common} name="showNotifications" label={t('optionsShowNotifications')} />
        <Check
          {...common}
          name="showPageButton"
          label={t('optionsShowPageButton')}
          hint={t('optionsShowPageButtonHint')}
        />
      </Section>

      <p class="muted">{t('optionsMoreLater')}</p>
      <p class="ok saved" aria-live="polite">
        {saved ? t('optionsSaved') : ''}
      </p>
    </main>
  );
}

render(<Options />, document.getElementById('app')!);
