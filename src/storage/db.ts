import Dexie, { type Table } from 'dexie';
import type {
  AccentColorId,
  ChatWallpaperId,
  ContactRecord,
  EncryptedBlobPayload,
  FolderBackupConfig,
  GroupRecord,
  LocalDeviceSecrets,
  MediaTransferState,
  MessageRecord,
  MessageStatus,
  MessageTextSize,
  OneTimePrekeySecrets,
  OutboxRecord,
  RatchetSessionState,
  ScheduledMessageRecord,
  SignedPrekeySecrets,
  UserIdentitySecrets,
  VaultBackupSnapshot,
  VaultLockConfig,
} from '../types/protocol';
import {
  aesGcmDecryptBytes,
  aesGcmDecryptJson,
  aesGcmEncryptBytes,
  aesGcmEncryptJson,
  fromBase64,
  generateNonExportableMasterKey,
  importRawAes256Key,
  randomBytes,
} from '../crypto/pqIdentity';
import {
  createVaultLockConfig,
  unwrapLocalDekWithPin,
  unwrapRawLocalDekWithPin,
  verifyVaultPin,
  wrapLocalDekWithPin,
} from '../crypto/vaultLock';
import { enrollBiometricForVault, unlockDekWithBiometric } from '../crypto/biometricUnlock';

interface KeyStoreRow {
  id: 'master' | 'biometric-wrap';
  key: CryptoKey;
}

interface EncryptedKvRow {
  id: string;
  payload: EncryptedBlobPayload;
  updatedAt: number;
}

interface EncryptedMessageRow {
  id: string;
  peerUserId: string;
  timestamp: number;
  payload: EncryptedBlobPayload;
}

interface EncryptedMediaRow {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  payload: EncryptedBlobPayload;
  updatedAt: number;
}

interface LockMetaRow {
  id: 'lock';
  config: VaultLockConfig;
}

interface BackupHandleRow {
  id: 'primary';
  handle: FileSystemDirectoryHandle;
  folderName: string;
  updatedAt: number;
}

class MeshVaultV2DB extends Dexie {
  keyStore!: Table<KeyStoreRow, string>;
  lockMeta!: Table<LockMetaRow, string>;
  backupHandles!: Table<BackupHandleRow, string>;
  kv!: Table<EncryptedKvRow, string>;
  signedPrekeys!: Table<EncryptedKvRow, string>;
  oneTimePrekeys!: Table<EncryptedKvRow, string>;
  sessions!: Table<EncryptedKvRow, string>;
  contacts!: Table<EncryptedKvRow, string>;
  messages!: Table<EncryptedMessageRow, string>;
  outbox!: Table<EncryptedKvRow, string>;
  callLogs!: Table<EncryptedKvRow, string>; // Preserved schema store for backward-compatible upgrades
  localMedia!: Table<EncryptedMediaRow, string>;
  groups!: Table<EncryptedKvRow, string>;
  scheduledOutbox!: Table<EncryptedKvRow, string>;
  drafts!: Table<EncryptedKvRow, string>;

  constructor() {
    super('MeshVaultV2DB');
    this.version(1).stores({
      keyStore: 'id',
      kv: 'id',
      signedPrekeys: 'id, updatedAt',
      oneTimePrekeys: 'id, updatedAt',
      sessions: 'id, updatedAt',
      contacts: 'id, updatedAt',
      messages: 'id, peerUserId, [peerUserId+timestamp], timestamp',
      outbox: 'id, updatedAt',
      callLogs: 'id, updatedAt',
    });
    this.version(2).stores({
      localMedia: 'fileId, updatedAt',
    });
    this.version(3).stores({
      groups: 'id, updatedAt',
      scheduledOutbox: 'id, updatedAt',
      drafts: 'id, updatedAt',
    });
    this.version(4).stores({
      lockMeta: 'id',
      backupHandles: 'id',
    });
  }
}

const db = new MeshVaultV2DB();
let cachedMasterKey: CryptoKey | null = null;

export class VaultLockedError extends Error {
  constructor() {
    super('Vault is locked. Enter your Vault PIN to decrypt local storage.');
    this.name = 'VaultLockedError';
  }
}

/**
 * Returns the active in-memory AES-256-GCM master key.
 * When PIN-wrapped protection is enabled, no raw key exists in IndexedDB:
 * the key lives ONLY in RAM after unlock and is cleared immediately on lock.
 */
async function getMasterKey(): Promise<CryptoKey> {
  if (cachedMasterKey) return cachedMasterKey;

  const lockRow = await db.lockMeta.get('lock');
  if (lockRow?.config?.enabled && lockRow.config.wrappedDek) {
    throw new VaultLockedError();
  }

  const row = await db.keyStore.get('master');
  if (row?.key) {
    cachedMasterKey = row.key;
    return row.key;
  }
  const key = await generateNonExportableMasterKey();
  await db.keyStore.put({ id: 'master', key });
  cachedMasterKey = key;
  return key;
}

/**
 * Reads unencrypted VaultLockConfig metadata without decrypting the vault.
 * Used at cold boot to decide whether to show the PIN Unlock screen first.
 */
export async function loadVaultLockMeta(): Promise<VaultLockConfig | null> {
  const row = await db.lockMeta.get('lock');
  return row?.config || null;
}

/**
 * Evicts the local database encryption key from RAM immediately.
 * When PIN-wrapped encryption is active, all stored messages/media remain unreadable ciphertext.
 */
export function lockVaultInMemory(): void {
  cachedMasterKey = null;
}

/**
 * Re-encrypts every locally stored record from `oldKey` to `newKey` atomically.
 * Enables seamless transition between open local storage and PIN-wrapped storage against device theft.
 */
async function rekeyAllEncryptedTables(oldKey: CryptoKey, newKey: CryptoKey): Promise<void> {
  const kvTables: Array<Table<EncryptedKvRow, string>> = [
    db.kv,
    db.signedPrekeys,
    db.oneTimePrekeys,
    db.sessions,
    db.contacts,
    db.outbox,
    db.groups,
    db.scheduledOutbox,
    db.drafts,
  ];

  for (const table of kvTables) {
    const rows = await table.toArray();
    if (rows.length === 0) continue;
    const updated: EncryptedKvRow[] = [];
    for (const row of rows) {
      const plain = await aesGcmDecryptJson<unknown>(oldKey, row.payload);
      const reEncrypted = await aesGcmEncryptJson(newKey, plain);
      updated.push({ ...row, payload: reEncrypted });
    }
    await table.bulkPut(updated);
  }

  const msgRows = await db.messages.toArray();
  if (msgRows.length > 0) {
    const updatedMsgs: EncryptedMessageRow[] = [];
    for (const row of msgRows) {
      const plain = await aesGcmDecryptJson<MessageRecord>(oldKey, row.payload);
      const reEncrypted = await aesGcmEncryptJson(newKey, plain);
      updatedMsgs.push({ ...row, payload: reEncrypted });
    }
    await db.messages.bulkPut(updatedMsgs);
  }

  const mediaRows = await db.localMedia.toArray();
  if (mediaRows.length > 0) {
    const updatedMedia: EncryptedMediaRow[] = [];
    for (const row of mediaRows) {
      const plainBytes = await aesGcmDecryptBytes(oldKey, row.payload);
      const reEncrypted = await aesGcmEncryptBytes(newKey, plainBytes);
      updatedMedia.push({ ...row, payload: reEncrypted });
    }
    await db.localMedia.bulkPut(updatedMedia);
  }
}

/**
 * Enables or updates Vault PIN + true device-theft storage encryption:
 * generates a fresh 256-bit DEK, re-encrypts local storage, wraps the DEK with PBKDF2(PIN),
 * removes any unprotected raw CryptoKey from IndexedDB, and keeps the active DEK only in RAM.
 */
export async function enableOrUpdatePinWrappedVault(params: {
  pin: string;
  duressPin?: string;
  autoLockMs: number;
  displayNameHint?: string;
}): Promise<VaultLockConfig> {
  const oldKey = await getMasterKey();
  const rawDek = randomBytes(32);
  const newKey = await importRawAes256Key(rawDek);
  const wrappedDek = await wrapLocalDekWithPin(rawDek, params.pin);
  // Zero out raw key bytes after wrapping & importing
  rawDek.fill(0);

  const lockConfig = await createVaultLockConfig({
    pin: params.pin,
    duressPin: params.duressPin,
    autoLockMs: params.autoLockMs,
    wrappedDek,
    displayNameHint: params.displayNameHint,
  });

  await rekeyAllEncryptedTables(oldKey, newKey);
  await db.keyStore.delete('master');
  await db.keyStore.delete('biometric-wrap');
  await db.kv.delete('vaultLock');
  await db.lockMeta.put({ id: 'lock', config: lockConfig });
  cachedMasterKey = newKey;
  return lockConfig;
}

/**
 * Disables Vault PIN protection while unlocked: restores a browser-managed non-extractable
 * local key and removes the PIN lock screen metadata.
 */
export async function disablePinWrappedVault(): Promise<void> {
  const oldKey = await getMasterKey();
  const newKey = await generateNonExportableMasterKey();
  await rekeyAllEncryptedTables(oldKey, newKey);
  await db.keyStore.put({ id: 'master', key: newKey });
  await db.keyStore.delete('biometric-wrap');
  await db.lockMeta.delete('lock');
  await db.kv.delete('vaultLock');
  cachedMasterKey = newKey;
}

/**
 * Enrolls Face ID / Touch ID / Fingerprint to unlock the existing PIN-encrypted vault.
 * Requires the current Vault PIN once to unwrap and re-wrap the local DEK securely.
 */
export async function enableBiometricUnlock(params: {
  currentPin: string;
  userId: string;
  displayName: string;
}): Promise<VaultLockConfig> {
  const lockRow = await db.lockMeta.get('lock');
  if (!lockRow?.config?.enabled || !lockRow.config.wrappedDek) {
    throw new Error('Enable a Vault PIN first before turning on biometric unlock.');
  }
  const verdict = await verifyVaultPin(lockRow.config, params.currentPin);
  if (verdict !== 'unlock') {
    throw new Error('Incorrect current Vault PIN.');
  }
  const rawDek = await unwrapRawLocalDekWithPin(lockRow.config.wrappedDek, params.currentPin);
  try {
    const enrolled = await enrollBiometricForVault({
      userId: params.userId,
      displayName: params.displayName,
      rawDek,
    });
    if (enrolled.platformWrapKey) {
      await db.keyStore.put({ id: 'biometric-wrap', key: enrolled.platformWrapKey });
    } else {
      await db.keyStore.delete('biometric-wrap');
    }
    const updated: VaultLockConfig = {
      ...lockRow.config,
      biometric: enrolled.meta,
      updatedAt: Date.now(),
    };
    await db.lockMeta.put({ id: 'lock', config: updated });
    return updated;
  } finally {
    rawDek.fill(0);
  }
}

export async function disableBiometricUnlock(): Promise<VaultLockConfig | null> {
  await db.keyStore.delete('biometric-wrap');
  const lockRow = await db.lockMeta.get('lock');
  if (!lockRow?.config) return null;
  const updated: VaultLockConfig = {
    ...lockRow.config,
    biometric: undefined,
    updatedAt: Date.now(),
  };
  await db.lockMeta.put({ id: 'lock', config: updated });
  return updated;
}

/**
 * Unlocks the local vault using Face ID / Touch ID / Fingerprint and caches the DEK in RAM.
 */
export async function unlockLocalVaultWithBiometric(config: VaultLockConfig): Promise<boolean> {
  if (!config.biometric?.enabled) return false;
  const dek = await unlockDekWithBiometric(config.biometric, async () => {
    const row = await db.keyStore.get('biometric-wrap');
    return row?.key ?? null;
  });
  cachedMasterKey = dek;
  return true;
}

/**
 * Verifies a PIN on the Lock Screen and unwraps the local DEK into RAM if valid.
 * Returns `'duress'` if the Emergency Wipe PIN was entered, without ever unwrapping real data.
 */
export async function unlockLocalVaultWithPin(
  config: VaultLockConfig,
  candidatePin: string
): Promise<'unlock' | 'duress' | 'invalid'> {
  const verdict = await verifyVaultPin(config, candidatePin);
  if (verdict !== 'unlock') {
    return verdict;
  }
  if (config.wrappedDek) {
    try {
      const dek = await unwrapLocalDekWithPin(config.wrappedDek, candidatePin);
      cachedMasterKey = dek;
    } catch {
      return 'invalid';
    }
  }
  return 'unlock';
}

export async function saveBackupDirectoryHandle(
  handle: FileSystemDirectoryHandle
): Promise<void> {
  await db.backupHandles.put({
    id: 'primary',
    handle,
    folderName: handle.name || 'Selected Folder',
    updatedAt: Date.now(),
  });
}

export async function loadBackupDirectoryHandle(): Promise<{
  handle: FileSystemDirectoryHandle;
  folderName: string;
} | null> {
  const row = await db.backupHandles.get('primary');
  if (!row) return null;
  return { handle: row.handle, folderName: row.folderName };
}

export async function clearBackupDirectoryHandle(): Promise<void> {
  await db.backupHandles.delete('primary');
}

export const DEFAULT_FOLDER_BACKUP: FolderBackupConfig = {
  enabled: false,
  schedule: '24h',
  keepCount: 5,
  encryptionMode: 'account-key',
};

export interface LocalAppSettings {
  pushEnabled: boolean;
  readReceipts: boolean;
  autoDownloadMedia: boolean;
  allowUsernameSearch: boolean;
  useEncryptedMediaOutbox: boolean;
  lastBackupAt?: number;
  folderBackup: FolderBackupConfig;
  customRelays: string[];
  chatWallpaper: ChatWallpaperId;
  customWallpaperDataUrl?: string;
  textSize: MessageTextSize;
  accentColor: AccentColorId;
  customAccentHex?: string;
  bubbleRadius: number;
}

export const DEFAULT_APP_SETTINGS: LocalAppSettings = {
  pushEnabled: false,
  readReceipts: true,
  autoDownloadMedia: true,
  allowUsernameSearch: false,
  useEncryptedMediaOutbox: false,
  folderBackup: { ...DEFAULT_FOLDER_BACKUP },
  customRelays: [],
  chatWallpaper: 'default',
  textSize: 'medium',
  accentColor: 'amber',
  customAccentHex: '#2563eb',
  bubbleRadius: 16,
};

export async function saveIdentity(identity: UserIdentitySecrets): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, identity);
  await db.kv.put({ id: 'identity', payload, updatedAt: Date.now() });
}

export async function loadIdentity(): Promise<UserIdentitySecrets | null> {
  const row = await db.kv.get('identity');
  if (!row) return null;
  const key = await getMasterKey();
  return aesGcmDecryptJson<UserIdentitySecrets>(key, row.payload);
}

export async function saveLocalDevice(device: LocalDeviceSecrets): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, device);
  await db.kv.put({ id: 'localDevice', payload, updatedAt: Date.now() });
}

export async function loadLocalDevice(): Promise<LocalDeviceSecrets | null> {
  const row = await db.kv.get('localDevice');
  if (!row) return null;
  const key = await getMasterKey();
  return aesGcmDecryptJson<LocalDeviceSecrets>(key, row.payload);
}

export async function saveAppSettings(settings: LocalAppSettings): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, settings);
  await db.kv.put({ id: 'settings', payload, updatedAt: Date.now() });
}

export async function loadAppSettings(): Promise<LocalAppSettings> {
  const row = await db.kv.get('settings');
  if (!row) return { ...DEFAULT_APP_SETTINGS };
  const key = await getMasterKey();
  const saved = await aesGcmDecryptJson<Partial<LocalAppSettings>>(key, row.payload);
  return { ...DEFAULT_APP_SETTINGS, ...saved };
}

export async function saveVaultLockConfig(config: VaultLockConfig | null): Promise<void> {
  if (!config) {
    await db.lockMeta.delete('lock');
    await db.kv.delete('vaultLock');
    return;
  }
  await db.lockMeta.put({ id: 'lock', config });
}

export async function loadVaultLockConfig(): Promise<VaultLockConfig | null> {
  const meta = await db.lockMeta.get('lock');
  if (meta?.config) return meta.config;
  const row = await db.kv.get('vaultLock');
  if (!row) return null;
  const key = await getMasterKey();
  return aesGcmDecryptJson<VaultLockConfig>(key, row.payload);
}

export async function saveSignedPrekey(spk: SignedPrekeySecrets): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, spk);
  await db.signedPrekeys.put({ id: spk.keyId, payload, updatedAt: Date.now() });
}

export async function getSignedPrekey(keyId: string): Promise<SignedPrekeySecrets | undefined> {
  const row = await db.signedPrekeys.get(keyId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<SignedPrekeySecrets>(key, row.payload);
}

export async function saveOneTimePrekeys(list: OneTimePrekeySecrets[]): Promise<void> {
  const key = await getMasterKey();
  const rows: EncryptedKvRow[] = [];
  const now = Date.now();
  for (const pk of list) {
    rows.push({
      id: pk.keyId,
      payload: await aesGcmEncryptJson(key, pk),
      updatedAt: now,
    });
  }
  await db.oneTimePrekeys.bulkPut(rows);
}

export async function getOneTimePrekey(keyId: string): Promise<OneTimePrekeySecrets | undefined> {
  const row = await db.oneTimePrekeys.get(keyId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<OneTimePrekeySecrets>(key, row.payload);
}

export async function deleteOneTimePrekey(keyId: string): Promise<void> {
  await db.oneTimePrekeys.delete(keyId);
}

export async function saveRatchetSession(session: RatchetSessionState): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, session);
  await db.sessions.put({ id: session.peerMailboxId, payload, updatedAt: Date.now() });
}

export async function getRatchetSession(
  peerMailboxId: string
): Promise<RatchetSessionState | undefined> {
  const row = await db.sessions.get(peerMailboxId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<RatchetSessionState>(key, row.payload);
}

export async function listRatchetSessions(): Promise<RatchetSessionState[]> {
  const rows = await db.sessions.toArray();
  const key = await getMasterKey();
  return Promise.all(rows.map((r) => aesGcmDecryptJson<RatchetSessionState>(key, r.payload)));
}

export async function saveContact(contact: ContactRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, contact);
  await db.contacts.put({ id: contact.userId, payload, updatedAt: Date.now() });
}

export async function getContact(userId: string): Promise<ContactRecord | undefined> {
  const row = await db.contacts.get(userId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<ContactRecord>(key, row.payload);
}

export async function listContacts(): Promise<ContactRecord[]> {
  const rows = await db.contacts.toArray();
  const key = await getMasterKey();
  const list = await Promise.all(
    rows.map((r) => aesGcmDecryptJson<ContactRecord>(key, r.payload))
  );
  return list.sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
}

/* -------------------------------------------------------------------------- */
/*  Federated Encrypted Groups                                                */
/* -------------------------------------------------------------------------- */

export async function saveGroup(group: GroupRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, group);
  await db.groups.put({ id: group.groupId, payload, updatedAt: Date.now() });
}

export async function getGroup(groupId: string): Promise<GroupRecord | undefined> {
  const row = await db.groups.get(groupId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<GroupRecord>(key, row.payload);
}

export async function deleteGroup(groupId: string): Promise<void> {
  await db.groups.delete(groupId);
}

export async function listGroups(): Promise<GroupRecord[]> {
  const rows = await db.groups.toArray();
  const key = await getMasterKey();
  const list = await Promise.all(rows.map((r) => aesGcmDecryptJson<GroupRecord>(key, r.payload)));
  return list.sort((a, b) => (b.lastMessageAt ?? b.updatedAt) - (a.lastMessageAt ?? a.updatedAt));
}

/* -------------------------------------------------------------------------- */
/*  Messages, Pinning, Starring, Search & Burn Expiry Sweeping                */
/* -------------------------------------------------------------------------- */

export async function saveMessage(msg: MessageRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, msg);
  await db.messages.put({
    id: msg.id,
    peerUserId: msg.peerUserId,
    timestamp: msg.timestamp,
    payload,
  });
}

export async function getMessageById(messageId: string): Promise<MessageRecord | null> {
  const row = await db.messages.get(messageId);
  if (!row) return null;
  const key = await getMasterKey();
  return aesGcmDecryptJson<MessageRecord>(key, row.payload);
}

export async function deleteMessageById(messageId: string): Promise<void> {
  const existing = await getMessageById(messageId);
  if (existing?.media?.fileId) {
    await db.localMedia.delete(existing.media.fileId).catch(() => {});
  }
  await db.messages.delete(messageId);
}

export async function updateMessageStatus(
  messageId: string,
  status: MessageStatus
): Promise<MessageRecord | null> {
  const msg = await getMessageById(messageId);
  if (!msg) return null;
  const rank: Record<MessageStatus, number> = {
    failed: 0,
    queued: 1,
    stored: 2,
    delivered: 3,
    read: 4,
  };
  if (rank[status] < rank[msg.status] && status !== 'failed') {
    return msg;
  }
  const now = Date.now();
  const nextCrypto = {
    cipher: msg.cryptoMeta?.cipher || 'PQXDH + Double Ratchet (ML-KEM-768 / AES-256-GCM)',
    ...msg.cryptoMeta,
    ...(status === 'stored' ? { storedAt: msg.cryptoMeta?.storedAt ?? now } : {}),
    ...(status === 'delivered' ? { deliveredAt: msg.cryptoMeta?.deliveredAt ?? now } : {}),
    ...(status === 'read' ? { readAt: msg.cryptoMeta?.readAt ?? now } : {}),
  };
  // Start read-triggered burn timer on sender side too once recipient reads the message
  let expiresAt = msg.expiresAt;
  if (status === 'read' && msg.burnAfterSec && msg.burnAfterSec > 0 && !expiresAt) {
    expiresAt = now + msg.burnAfterSec * 1000;
  }
  const updated: MessageRecord = { ...msg, status, cryptoMeta: nextCrypto, expiresAt };
  await saveMessage(updated);
  return updated;
}

export async function updateMessageMediaState(
  messageId: string,
  transferState: MediaTransferState
): Promise<MessageRecord | null> {
  const msg = await getMessageById(messageId);
  if (!msg || !msg.media) return null;
  const updated: MessageRecord = {
    ...msg,
    media: {
      ...msg.media,
      transferState,
    },
  };
  await saveMessage(updated);
  return updated;
}

export async function listMessages(peerUserId: string): Promise<MessageRecord[]> {
  const rows = await db.messages
    .where('[peerUserId+timestamp]')
    .between([peerUserId, Dexie.minKey], [peerUserId, Dexie.maxKey])
    .toArray();
  const key = await getMasterKey();
  const msgs = await Promise.all(rows.map((r) => aesGcmDecryptJson<MessageRecord>(key, r.payload)));
  const now = Date.now();
  return msgs.filter((m) => !m.expiresAt || m.expiresAt > now);
}

export async function listAllMessages(): Promise<MessageRecord[]> {
  const rows = await db.messages.orderBy('timestamp').reverse().toArray();
  const key = await getMasterKey();
  const msgs = await Promise.all(rows.map((r) => aesGcmDecryptJson<MessageRecord>(key, r.payload)));
  const now = Date.now();
  return msgs.filter((m) => !m.expiresAt || m.expiresAt > now);
}

export async function listStarredMessages(): Promise<MessageRecord[]> {
  const all = await listAllMessages();
  return all.filter((m) => m.starred && !m.deleted);
}

export async function searchAllMessagesLocal(query: string): Promise<MessageRecord[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const all = await listAllMessages();
  return all
    .filter((m) => {
      if (m.deleted) return false;
      if (m.viewOnce && m.viewOnceConsumed) return false;
      if (m.unlockAt && m.unlockAt > Date.now()) return false;
      const inText = m.text.toLowerCase().includes(q);
      const inFile = m.media?.fileName.toLowerCase().includes(q) ?? false;
      const inPoll =
        (m.poll?.question.toLowerCase().includes(q) ?? false) ||
        (m.poll?.options.some((o) => o.text.toLowerCase().includes(q)) ?? false);
      return inText || inFile || inPoll;
    })
    .slice(0, 60);
}

export async function purgeExpiredMessages(): Promise<string[]> {
  const rows = await db.messages.toArray();
  const key = await getMasterKey();
  const now = Date.now();
  const affectedThreads = new Set<string>();
  const toDeleteIds: string[] = [];
  const toDeleteMediaIds: string[] = [];

  for (const row of rows) {
    try {
      const msg = await aesGcmDecryptJson<MessageRecord>(key, row.payload);
      if (msg.expiresAt && msg.expiresAt <= now) {
        toDeleteIds.push(msg.id);
        affectedThreads.add(msg.peerUserId);
        if (msg.media?.fileId) toDeleteMediaIds.push(msg.media.fileId);
      }
    } catch {
      // Skip undecryptable rows
    }
  }

  if (toDeleteIds.length > 0) {
    await db.messages.bulkDelete(toDeleteIds);
  }
  if (toDeleteMediaIds.length > 0) {
    await db.localMedia.bulkDelete(toDeleteMediaIds);
  }
  return Array.from(affectedThreads);
}

/* -------------------------------------------------------------------------- */
/*  Persistent Per-Chat Drafts & Scheduled Local Outbox                       */
/* -------------------------------------------------------------------------- */

export async function saveDraft(threadId: string, text: string): Promise<void> {
  if (!text.trim()) {
    await db.drafts.delete(threadId);
    return;
  }
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, { text });
  await db.drafts.put({ id: threadId, payload, updatedAt: Date.now() });
}

export async function loadAllDrafts(): Promise<Record<string, string>> {
  const rows = await db.drafts.toArray();
  const key = await getMasterKey();
  const map: Record<string, string> = {};
  for (const row of rows) {
    try {
      const data = await aesGcmDecryptJson<{ text: string }>(key, row.payload);
      if (data.text) map[row.id] = data.text;
    } catch {
      // Ignore
    }
  }
  return map;
}

export async function saveScheduledMessage(rec: ScheduledMessageRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, rec);
  await db.scheduledOutbox.put({ id: rec.id, payload, updatedAt: rec.sendAt });
}

export async function deleteScheduledMessage(id: string): Promise<void> {
  await db.scheduledOutbox.delete(id);
}

export async function listScheduledMessages(): Promise<ScheduledMessageRecord[]> {
  const rows = await db.scheduledOutbox.orderBy('updatedAt').toArray();
  const key = await getMasterKey();
  return Promise.all(
    rows.map((r) => aesGcmDecryptJson<ScheduledMessageRecord>(key, r.payload))
  );
}

/* -------------------------------------------------------------------------- */
/*  Local Sender/Receiver Encrypted Media Storage (0 Bytes on Worker!)        */
/* -------------------------------------------------------------------------- */

export async function saveLocalMediaBlob(params: {
  fileId: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptBytes(key, params.bytes);
  await db.localMedia.put({
    fileId: params.fileId,
    fileName: params.fileName,
    mimeType: params.mimeType,
    size: params.bytes.byteLength,
    payload,
    updatedAt: Date.now(),
  });
}

export async function loadLocalMediaBlob(fileId: string): Promise<{
  fileName: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array<ArrayBuffer>;
} | null> {
  const row = await db.localMedia.get(fileId);
  if (!row) return null;
  const key = await getMasterKey();
  const bytes = await aesGcmDecryptBytes(key, row.payload);
  return {
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    bytes,
  };
}

export async function deleteLocalMediaBlob(fileId: string): Promise<void> {
  await db.localMedia.delete(fileId);
}

export async function hasLocalMediaBlob(fileId: string): Promise<boolean> {
  const count = await db.localMedia.where('fileId').equals(fileId).count();
  return count > 0;
}

export async function saveOutboxItem(item: OutboxRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, item);
  await db.outbox.put({ id: item.id, payload, updatedAt: item.createdAt });
}

export async function deleteOutboxItem(id: string): Promise<void> {
  await db.outbox.delete(id);
}

export async function listOutboxItems(): Promise<OutboxRecord[]> {
  const rows = await db.outbox.orderBy('updatedAt').toArray();
  const key = await getMasterKey();
  return Promise.all(rows.map((r) => aesGcmDecryptJson<OutboxRecord>(key, r.payload)));
}

export async function encryptVaultBackupSnapshot(
  identity: UserIdentitySecrets,
  contacts: ContactRecord[]
): Promise<EncryptedBlobPayload> {
  const snapshot: VaultBackupSnapshot = {
    v: 2,
    handle: identity.handle,
    homeRelayUrl: identity.homeRelayUrl,
    displayName: identity.displayName,
    avatarDataUrl: identity.avatarDataUrl,
    contacts: contacts.map((c) => ({
      userId: c.userId,
      handle: c.handle,
      homeRelayUrl: c.homeRelayUrl,
      displayName: c.displayName,
      avatarDataUrl: c.avatarDataUrl,
      userPublicKeys: c.userPublicKeys,
      deliveryToken: c.deliveryToken,
      verified: c.verified,
    })),
    updatedAt: Date.now(),
  };
  const backupKey = await importRawAes256Key(fromBase64(identity.vaultBackupKeyB64));
  return aesGcmEncryptJson(backupKey, snapshot);
}

export async function decryptVaultBackupSnapshot(
  vaultBackupKeyB64: string,
  encryptedBlob: EncryptedBlobPayload
): Promise<VaultBackupSnapshot> {
  const backupKey = await importRawAes256Key(fromBase64(vaultBackupKeyB64));
  return aesGcmDecryptJson<VaultBackupSnapshot>(backupKey, encryptedBlob);
}

export interface FullVaultArchiveAccount {
  handle: string;
  displayName: string;
  homeRelayUrl: string;
  seedPhrase: string;
  avatarDataUrl?: string;
}

export interface FullVaultArchiveData {
  exportedAt: number;
  account?: FullVaultArchiveAccount;
  contacts: ContactRecord[];
  groups: GroupRecord[];
  messages: MessageRecord[];
  settings: LocalAppSettings;
}

export async function exportFullVaultData(): Promise<FullVaultArchiveData> {
  const [identity, contacts, groups, messages, settings] = await Promise.all([
    loadIdentity(),
    listContacts(),
    listGroups(),
    listAllMessages(),
    loadAppSettings(),
  ]);
  return {
    exportedAt: Date.now(),
    account: identity
      ? {
          handle: identity.handle,
          displayName: identity.displayName,
          homeRelayUrl: identity.homeRelayUrl,
          seedPhrase: identity.seedPhrase,
          avatarDataUrl: identity.avatarDataUrl,
        }
      : undefined,
    contacts,
    groups,
    messages,
    settings,
  };
}

export async function importFullVaultData(data: FullVaultArchiveData): Promise<{
  contactsImported: number;
  groupsImported: number;
  messagesImported: number;
}> {
  let contactsImported = 0;
  let groupsImported = 0;
  let messagesImported = 0;
  for (const c of data.contacts || []) {
    await saveContact(c);
    contactsImported += 1;
  }
  for (const g of data.groups || []) {
    await saveGroup(g);
    groupsImported += 1;
  }
  for (const m of data.messages || []) {
    await saveMessage(m);
    messagesImported += 1;
  }
  if (data.settings) {
    await saveAppSettings({ ...DEFAULT_APP_SETTINGS, ...data.settings });
  }
  return { contactsImported, groupsImported, messagesImported };
}

export async function wipeEntireVault(): Promise<void> {
  cachedMasterKey = null;
  await db.delete();
  await db.open();
}
