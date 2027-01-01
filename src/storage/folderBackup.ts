import type {
  BackupSchedule,
  EncryptedVaultArchiveV1,
  FolderBackupConfig,
  UserIdentitySecrets,
} from '../types/protocol';
import { encryptVaultArchive } from '../crypto/vaultLock';
import {
  clearBackupDirectoryHandle,
  exportFullVaultData,
  loadBackupDirectoryHandle,
  saveBackupDirectoryHandle,
} from './db';

const BACKUP_FILE_PREFIX = 'meshvault-backup-';
const BACKUP_FILE_EXT = '.mvault';

type PermissionStateCompat = 'granted' | 'denied' | 'prompt';

interface DirectoryHandleWithPerm extends FileSystemDirectoryHandle {
  queryPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionStateCompat>;
  requestPermission?: (opts: { mode: 'read' | 'readwrite' }) => Promise<PermissionStateCompat>;
}

export type FolderPermissionStatus = 'granted' | 'needs-permission' | 'not-set' | 'unsupported';

export function isFolderPickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export function getScheduleIntervalMs(schedule: BackupSchedule): number {
  switch (schedule) {
    case '6h':
      return 6 * 60 * 60 * 1000;
    case '7d':
      return 7 * 24 * 60 * 60 * 1000;
    case '24h':
    default:
      return 24 * 60 * 60 * 1000;
  }
}

export function formatBackupFileName(ts = Date.now()): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  return `${BACKUP_FILE_PREFIX}${stamp}${BACKUP_FILE_EXT}`;
}

export async function getBackupFolderStatus(): Promise<{
  status: FolderPermissionStatus;
  folderName?: string;
}> {
  if (!isFolderPickerSupported()) {
    return { status: 'unsupported' };
  }
  const saved = await loadBackupDirectoryHandle();
  if (!saved) {
    return { status: 'not-set' };
  }
  const handle = saved.handle as DirectoryHandleWithPerm;
  try {
    const perm = handle.queryPermission
      ? await handle.queryPermission({ mode: 'readwrite' })
      : 'granted';
    return {
      status: perm === 'granted' ? 'granted' : 'needs-permission',
      folderName: saved.folderName,
    };
  } catch {
    return { status: 'needs-permission', folderName: saved.folderName };
  }
}

export async function pickBackupFolder(): Promise<{
  folderName: string;
  handle: FileSystemDirectoryHandle;
}> {
  if (!isFolderPickerSupported()) {
    throw new Error('This browser does not allow choosing a backup folder directly. Use Save Backup File instead.');
  }
  const picker = (
    window as unknown as {
      showDirectoryPicker: (opts?: {
        id?: string;
        mode?: 'read' | 'readwrite';
        startIn?: string;
      }) => Promise<FileSystemDirectoryHandle>;
    }
  ).showDirectoryPicker;

  const handle = await picker({
    id: 'meshvault-backups',
    mode: 'readwrite',
    startIn: 'documents',
  });

  await saveBackupDirectoryHandle(handle);
  return { folderName: handle.name || 'Selected Folder', handle };
}

export async function requestSavedFolderPermission(): Promise<boolean> {
  const saved = await loadBackupDirectoryHandle();
  if (!saved) return false;
  const handle = saved.handle as DirectoryHandleWithPerm;
  if (!handle.requestPermission) return true;
  const perm = await handle.requestPermission({ mode: 'readwrite' });
  return perm === 'granted';
}

export async function disconnectBackupFolder(): Promise<void> {
  await clearBackupDirectoryHandle();
}

async function buildEncryptedArchive(params: {
  identity: UserIdentitySecrets;
  encryptionMode: FolderBackupConfig['encryptionMode'];
  customPassword?: string;
}): Promise<EncryptedVaultArchiveV1> {
  const data = await exportFullVaultData();
  if (params.encryptionMode === 'custom-password') {
    if (!params.customPassword || params.customPassword.trim().length < 6) {
      throw new Error('Enter a backup password of at least 6 characters.');
    }
    return encryptVaultArchive(params.customPassword.trim(), data, 'password');
  }
  return encryptVaultArchive(params.identity.seedPhrase, data, 'recovery-phrase');
}

async function pruneOldBackups(
  dirHandle: DirectoryHandleWithPerm,
  keepCount: number
): Promise<void> {
  if (!dirHandle.entries) return;
  const matching: string[] = [];
  try {
    for await (const [name, entry] of dirHandle.entries()) {
      if (
        entry.kind === 'file' &&
        name.startsWith(BACKUP_FILE_PREFIX) &&
        name.endsWith(BACKUP_FILE_EXT)
      ) {
        matching.push(name);
      }
    }
    // Filenames contain YYYY-MM-DD-HHmm so reverse lexicographical sort puts newest first
    matching.sort((a, b) => b.localeCompare(a));
    const toRemove = matching.slice(Math.max(1, keepCount));
    for (const staleName of toRemove) {
      await dirHandle.removeEntry(staleName).catch(() => {});
    }
  } catch {
    // Ignore pruning errors if browser restricts directory enumeration
  }
}

/**
 * Writes a fresh AES-256-GCM encrypted `.mvault` archive directly into the user's chosen folder
 * and prunes older rolling copies beyond `keepCount`.
 */
export async function writeEncryptedBackupToFolder(params: {
  identity: UserIdentitySecrets;
  config: FolderBackupConfig;
  customPassword?: string;
  requestPermissionIfNeeded?: boolean;
}): Promise<{ fileName: string; writtenAt: number; sizeBytes: number }> {
  const saved = await loadBackupDirectoryHandle();
  if (!saved) {
    throw new Error('Choose a backup folder first.');
  }
  const dirHandle = saved.handle as DirectoryHandleWithPerm;
  let perm: PermissionStateCompat = dirHandle.queryPermission
    ? await dirHandle.queryPermission({ mode: 'readwrite' })
    : 'granted';

  if (perm !== 'granted' && params.requestPermissionIfNeeded && dirHandle.requestPermission) {
    perm = await dirHandle.requestPermission({ mode: 'readwrite' });
  }
  if (perm !== 'granted') {
    throw new Error('Folder permission needed. Tap Allow Backup Folder to resume automatic backups.');
  }

  const archive = await buildEncryptedArchive({
    identity: params.identity,
    encryptionMode: params.config.encryptionMode,
    customPassword: params.customPassword,
  });

  const json = JSON.stringify(archive);
  const bytes = new TextEncoder().encode(json);
  const now = Date.now();
  const fileName = formatBackupFileName(now);

  const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(bytes);
  await writable.close();

  await pruneOldBackups(dirHandle, params.config.keepCount || 5);

  return { fileName, writtenAt: now, sizeBytes: bytes.byteLength };
}

/**
 * Universal fallback for iOS Safari / Firefox or one-tap manual saves:
 * triggers a browser download of an encrypted `.mvault` archive.
 */
export async function downloadEncryptedBackupFile(params: {
  identity: UserIdentitySecrets;
  encryptionMode: FolderBackupConfig['encryptionMode'];
  customPassword?: string;
}): Promise<{ fileName: string; writtenAt: number; sizeBytes: number }> {
  const archive = await buildEncryptedArchive(params);
  const json = JSON.stringify(archive);
  const blob = new Blob([json], { type: 'application/octet-stream' });
  const now = Date.now();
  const fileName = formatBackupFileName(now);

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);

  return { fileName, writtenAt: now, sizeBytes: blob.size };
}

export function isBackupOverdue(config: FolderBackupConfig, now = Date.now()): boolean {
  if (!config.enabled) return false;
  if (!config.lastAutoBackupAt) return true;
  return now - config.lastAutoBackupAt >= getScheduleIntervalMs(config.schedule);
}
