import type {
  ContactRecord,
  DecryptedEnvelopeContent,
  LocalDeviceSecrets,
} from '../types/protocol';
import {
  concatBytes,
  decryptRawAesGcm,
  encryptRawAesGcm,
  fromBase64,
  randomBytes,
  sha256Hex,
  toBase64,
  toHex,
} from '../crypto/pqIdentity';
import {
  getMessageById,
  loadLocalMediaBlob,
  saveLocalMediaBlob,
  updateMessageMediaState,
} from '../storage/db';
import { FREE_STUN_ICE_SERVERS } from './relayClient';
import type { FederatedSyncEngine } from './syncEngine';
import { resolveMediaMimeType } from '../utils/mediaHelpers';

import {
  downloadAndDecryptFromOutbox,
  encryptAndUploadToOutbox,
  type EncryptedBlobStore,
} from './encryptedBlobStore';
import type { MediaAttachmentMeta, VoiceNoteMeta } from '../types/protocol';

const CHUNK_SIZE = 48 * 1024; // 48 KB encrypted chunks over WebRTC DataChannel
const MAX_MEDIA_FILE_BYTES = 50 * 1024 * 1024; // 50 MB sender-hosted limit (0 bytes on Worker!)
const MAX_RELAY_STREAM_BYTES = 25 * 1024 * 1024; // 25 MB automatic encrypted relay-stream fallback when UDP/P2P is blocked
const P2P_FALLBACK_TIMEOUT_MS = 1_800;
const SENDER_RESPONSE_TIMEOUT_MS = 10_000;

export type MediaSignal = Extract<
  DecryptedEnvelopeContent,
  {
    kind:
      | 'media_request'
      | 'media_webrtc_offer'
      | 'media_webrtc_answer'
      | 'media_webrtc_ice'
      | 'media_chunk'
      | 'media_ack'
      | 'media_unavailable';
  }
>;

interface ActiveTransfer {
  transferId: string;
  fileId: string;
  messageId: string;
  peer: ContactRecord;
  pc: RTCPeerConnection;
  queuedIce: RTCIceCandidateInit[];
  transferKey?: Uint8Array<ArrayBuffer>;
  fallbackTimer?: number;
  streamingStarted?: boolean;
}

interface RelayReceiveBuffer {
  fileId: string;
  messageId: string;
  fileName: string;
  mimeType: string;
  totalChunks: number;
  transferKey: Uint8Array<ArrayBuffer>;
  chunks: Map<number, Uint8Array>;
}

/**
 * Generates a lightweight compressed preview thumbnail (< 8 KB) for images
 * so the receiver immediately sees a preview even while the sender is offline.
 */
export async function generateImageThumbnail(file: File): Promise<string | undefined> {
  if (!file.type.startsWith('image/')) return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = 140;
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const dataUrl = canvas.toDataURL('image/jpeg', 0.6);
    return dataUrl.length < 16_000 ? dataUrl : undefined;
  } catch {
    return undefined;
  }
}

export class SenderHostedMediaEngine {
  private homeRelayUrl: string;
  private localDevice: LocalDeviceSecrets;
  private syncEngine: FederatedSyncEngine;
  private onProgress: (messageId: string, pct: number) => void;
  private onMediaUpdated: (peerUserId: string, messageId: string) => void;
  private onMediaError?: (peerUserId: string, messageId: string, error: string | null) => void;

  private transfers = new Map<string, ActiveTransfer>();
  private earlyIce = new Map<string, RTCIceCandidateInit[]>();
  private relayBuffers = new Map<string, RelayReceiveBuffer>();
  private inFlightMessageIds = new Set<string>();
  private requestTimers = new Map<string, number>();

  constructor(params: {
    homeRelayUrl: string;
    localDevice: LocalDeviceSecrets;
    syncEngine: FederatedSyncEngine;
    onProgress: (messageId: string, pct: number) => void;
    onMediaUpdated: (peerUserId: string, messageId: string) => void;
    onMediaError?: (peerUserId: string, messageId: string, error: string | null) => void;
  }) {
    this.homeRelayUrl = params.homeRelayUrl;
    this.localDevice = params.localDevice;
    this.syncEngine = params.syncEngine;
    this.onProgress = params.onProgress;
    this.onMediaUpdated = params.onMediaUpdated;
    this.onMediaError = params.onMediaError;
  }

  private clearRequestTimer(messageId: string): void {
    const timer = this.requestTimers.get(messageId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.requestTimers.delete(messageId);
    }
  }

  public stopAll(): void {
    for (const t of this.transfers.values()) {
      if (t.fallbackTimer) window.clearTimeout(t.fallbackTimer);
      try {
        t.pc.close();
      } catch {
        // Ignore
      }
    }
    for (const timer of this.requestTimers.values()) {
      window.clearTimeout(timer);
    }
    this.transfers.clear();
    this.earlyIce.clear();
    this.relayBuffers.clear();
    this.inFlightMessageIds.clear();
    this.requestTimers.clear();
  }

  /**
   * Sender side: stores full encrypted file ONLY on sender's own device (IndexedDB)
   * and optionally uploads opaque ciphertext if an EncryptedBlobStore is opted-in.
   */
  public async prepareOutgoingFile(
    file: File,
    opts?: { outboxStore?: EncryptedBlobStore; outboxTtlHours?: number }
  ): Promise<Omit<MediaAttachmentMeta, 'transferState'>> {
    if (file.size > MAX_MEDIA_FILE_BYTES) {
      throw new Error('Files up to 50 MB are supported.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = await sha256Hex(bytes);
    const fileId = `med_${Date.now()}_${toHex(randomBytes(6))}`;
    const thumbDataUrl = await generateImageThumbnail(file);

    const mimeType = resolveMediaMimeType(file.type, file.name);
    await saveLocalMediaBlob({
      fileId,
      fileName: file.name,
      mimeType,
      bytes,
    });

    let outboxRef;
    if (opts?.outboxStore && opts.outboxStore.provider !== 'none') {
      try {
        outboxRef = await encryptAndUploadToOutbox({
          store: opts.outboxStore,
          plaintextBytes: bytes,
          ttlHours: opts.outboxTtlHours,
        });
      } catch {
        // Fall back gracefully to sender-hosted P2P
      }
    }

    return {
      fileId,
      fileName: file.name,
      mimeType,
      size: file.size,
      sha256: hash,
      thumbDataUrl,
      outboxRef,
    };
  }

  public async prepareOutgoingVoiceNote(params: {
    blob: Blob;
    mimeType: string;
    voiceMeta: VoiceNoteMeta;
    outboxStore?: EncryptedBlobStore;
    outboxTtlHours?: number;
  }): Promise<Omit<MediaAttachmentMeta, 'transferState'>> {
    const ext = params.mimeType.includes('mp4') ? 'm4a' : 'webm';
    const fileName = `voice-note-${new Date().toISOString().slice(11, 19).replace(/:/g, '-')}.${ext}`;
    const bytes = new Uint8Array(await params.blob.arrayBuffer());
    const hash = await sha256Hex(bytes);
    const fileId = `voc_${Date.now()}_${toHex(randomBytes(6))}`;

    await saveLocalMediaBlob({
      fileId,
      fileName,
      mimeType: params.mimeType,
      bytes,
    });

    let outboxRef;
    if (params.outboxStore && params.outboxStore.provider !== 'none') {
      try {
        outboxRef = await encryptAndUploadToOutbox({
          store: params.outboxStore,
          plaintextBytes: bytes,
          ttlHours: params.outboxTtlHours,
        });
      } catch {
        // Graceful sender-hosted fallback
      }
    }

    return {
      fileId,
      fileName,
      mimeType: params.mimeType,
      size: bytes.byteLength,
      sha256: hash,
      voiceMeta: params.voiceMeta,
      outboxRef,
    };
  }

  /**
   * Receiver side: if an optional encrypted outboxRef is attached, pulls & decrypts offline directly;
   * otherwise sends an encrypted direct pull request to the sender's device.
   */
  public async requestMediaFromSender(
    contact: ContactRecord,
    messageId: string,
    fileId: string,
    opts?: { force?: boolean; isAutoLive?: boolean }
  ): Promise<void> {
    if (!opts?.force && this.inFlightMessageIds.has(messageId)) {
      return;
    }

    // Attempt opt-in encrypted outbox pull first if present
    const existingMsg = await getMessageById(messageId);
    if (existingMsg?.media?.outboxRef) {
      this.inFlightMessageIds.add(messageId);
      await updateMessageMediaState(messageId, 'transferring');
      this.onMediaUpdated(existingMsg.peerUserId, messageId);
      try {
        const plain = await downloadAndDecryptFromOutbox(existingMsg.media.outboxRef);
        if (plain) {
          const actualHash = await sha256Hex(plain);
          if (!existingMsg.media.sha256 || actualHash === existingMsg.media.sha256) {
            await saveLocalMediaBlob({
              fileId,
              fileName: existingMsg.media.fileName,
              mimeType: resolveMediaMimeType(existingMsg.media.mimeType, existingMsg.media.fileName),
              bytes: plain,
            });
            await updateMessageMediaState(messageId, 'downloaded');
            this.inFlightMessageIds.delete(messageId);
            this.onProgress(messageId, 100);
            this.onMediaUpdated(existingMsg.peerUserId, messageId);
            return;
          }
        }
      } catch {
        // Fall through to live P2P pull if blob expired or unreachable
      }
      this.inFlightMessageIds.delete(messageId);
    }

    this.inFlightMessageIds.add(messageId);
    this.clearRequestTimer(messageId);
    this.onMediaError?.(contact.userId, messageId, null);

    const transferId = `tx_${Date.now()}_${toHex(randomBytes(5))}`;
    await updateMessageMediaState(messageId, 'requested');
    this.onMediaUpdated(existingMsg?.peerUserId || contact.userId, messageId);

    const timer = window.setTimeout(() => {
      this.requestTimers.delete(messageId);
      if (!this.inFlightMessageIds.has(messageId)) return;
      this.inFlightMessageIds.delete(messageId);
      void (async () => {
        const latest = await getMessageById(messageId);
        if (!latest?.media || latest.media.transferState === 'downloaded' || latest.media.transferState === 'transferring') {
          return;
        }
        const nextState = opts?.isAutoLive ? 'available' : 'failed';
        await updateMessageMediaState(messageId, nextState);
        this.onMediaError?.(
          latest.peerUserId,
          messageId,
          opts?.isAutoLive
            ? 'Sender went offline before the file could stream. Tap Download once they are back online.'
            : 'Sender is currently offline or their app is closed. Ask them to open MeshVault, then tap Retry.'
        );
        this.onMediaUpdated(latest.peerUserId, messageId);
      })();
    }, SENDER_RESPONSE_TIMEOUT_MS);
    this.requestTimers.set(messageId, timer);

    try {
      await this.syncEngine.sendMediaSignal(
        contact,
        {
          kind: 'media_request',
          transferId,
          fileId,
          messageId,
          timestamp: Date.now(),
        },
        { direct: true }
      );
    } catch (err) {
      this.clearRequestTimer(messageId);
      this.inFlightMessageIds.delete(messageId);
      await updateMessageMediaState(messageId, opts?.isAutoLive ? 'available' : 'failed');
      this.onMediaError?.(
        existingMsg?.peerUserId || contact.userId,
        messageId,
        'Could not reach relay right now. Check your connection and tap Retry.'
      );
      this.onMediaUpdated(existingMsg?.peerUserId || contact.userId, messageId);
      throw err;
    }
  }

  public async handleSignal(sender: ContactRecord, signal: MediaSignal): Promise<void> {
    if (signal.kind === 'media_request') {
      await this.handleIncomingRequest(sender, signal);
      return;
    }
    if (signal.kind === 'media_webrtc_offer') {
      await this.handleIncomingOffer(sender, signal);
      return;
    }
    if (signal.kind === 'media_webrtc_answer') {
      const tx = this.transfers.get(signal.transferId);
      if (!tx) return;
      await tx.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
      for (const cand of tx.queuedIce) {
        await tx.pc.addIceCandidate(cand).catch(() => {});
      }
      tx.queuedIce = [];
      return;
    }
    if (signal.kind === 'media_webrtc_ice') {
      const tx = this.transfers.get(signal.transferId);
      if (!tx) {
        const list = this.earlyIce.get(signal.transferId) ?? [];
        list.push(signal.candidate);
        this.earlyIce.set(signal.transferId, list);
        return;
      }
      if (tx.pc.remoteDescription) {
        await tx.pc.addIceCandidate(signal.candidate).catch(() => {});
      } else {
        tx.queuedIce.push(signal.candidate);
      }
      return;
    }
    if (signal.kind === 'media_chunk') {
      await this.handleIncomingRelayChunk(sender, signal);
      return;
    }
    if (signal.kind === 'media_unavailable') {
      this.clearRequestTimer(signal.messageId);
      this.inFlightMessageIds.delete(signal.messageId);
      await updateMessageMediaState(signal.messageId, 'failed');
      const reasonText =
        signal.reason === 'too_large_for_relay'
          ? 'File is too large for relay fallback (>25 MB) and a direct connection could not be opened.'
          : "This file is no longer available on the sender's device.";
      this.onMediaError?.(sender.userId, signal.messageId, reasonText);
      this.onMediaUpdated(sender.userId, signal.messageId);
      return;
    }
    if (signal.kind === 'media_ack') {
      await updateMessageMediaState(signal.messageId, 'downloaded');
      this.onMediaUpdated(sender.userId, signal.messageId);
    }
  }

  private async handleIncomingRequest(
    receiver: ContactRecord,
    req: Extract<MediaSignal, { kind: 'media_request' }>
  ): Promise<void> {
    const blob = await loadLocalMediaBlob(req.fileId);
    if (!blob) {
      await this.syncEngine
        .sendMediaSignal(
          receiver,
          {
            kind: 'media_unavailable',
            transferId: req.transferId,
            fileId: req.fileId,
            messageId: req.messageId,
            reason: 'file_deleted',
            timestamp: Date.now(),
          },
          { direct: true }
        )
        .catch(() => {});
      return;
    }

    // Calls-only TURN policy: file transfers use free STUN / direct mesh P2P + 3s encrypted chunk fallback (0 TURN bytes!)
    const pc = new RTCPeerConnection({ iceServers: FREE_STUN_ICE_SERVERS });
    const transferKey = randomBytes(32);
    const transferKeyB64 = toBase64(transferKey);

    const tx: ActiveTransfer = {
      transferId: req.transferId,
      fileId: req.fileId,
      messageId: req.messageId,
      peer: receiver,
      pc,
      queuedIce: [],
      transferKey,
      streamingStarted: false,
    };
    this.transfers.set(req.transferId, tx);

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        void this.syncEngine
          .sendMediaSignal(receiver, {
            kind: 'media_webrtc_ice',
            transferId: req.transferId,
            candidate: e.candidate.toJSON(),
            timestamp: Date.now(),
          })
          .catch(() => {});
      }
    };

    const channel = pc.createDataChannel('mv-media', { ordered: true });
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = 256 * 1024;

    channel.onopen = async () => {
      if (tx.streamingStarted) return;
      tx.streamingStarted = true;
      if (tx.fallbackTimer) {
        window.clearTimeout(tx.fallbackTimer);
        tx.fallbackTimer = undefined;
      }
      try {
        const total = blob.bytes.byteLength;
        const totalChunks = Math.max(1, Math.ceil(total / CHUNK_SIZE));
        channel.send(
          JSON.stringify({
            type: 'meta',
            fileId: req.fileId,
            fileName: blob.fileName,
            mimeType: blob.mimeType,
            size: total,
            totalChunks,
          })
        );

        for (let i = 0; i < totalChunks; i++) {
          if (channel.readyState !== 'open') break;
          if (channel.bufferedAmount > 512 * 1024) {
            await new Promise<void>((resolve) => {
              channel.onbufferedamountlow = () => {
                channel.onbufferedamountlow = null;
                resolve();
              };
            });
          }
          const slice = blob.bytes.subarray(i * CHUNK_SIZE, Math.min(total, (i + 1) * CHUNK_SIZE));
          const enc = await encryptRawAesGcm(transferKey, slice);
          const nonceBytes = fromBase64(enc.nonce);
          const cipherBytes = fromBase64(enc.ciphertext);
          // Wire chunk: [12-byte nonce][ciphertext+tag]
          const frame = concatBytes(nonceBytes, cipherBytes);
          channel.send(frame.buffer);
          this.onProgress(req.messageId, Math.round(((i + 1) / totalChunks) * 100));
        }
        channel.send(JSON.stringify({ type: 'done' }));
      } catch {
        this.cleanupTransfer(req.transferId);
      }
    };

    // Automatic fallback: if P2P DataChannel doesn't open within 1.8s (or ICE fails),
    // stream AES-256-GCM encrypted chunks ephemerally through the PQ ratchet WebSocket (0 long-term storage!)
    const startRelayFallback = () => {
      if (tx.streamingStarted || channel.readyState === 'open') return;
      if (tx.fallbackTimer) {
        window.clearTimeout(tx.fallbackTimer);
        tx.fallbackTimer = undefined;
      }
      tx.streamingStarted = true;

      if (blob.bytes.byteLength > MAX_RELAY_STREAM_BYTES) {
        void this.syncEngine
          .sendMediaSignal(
            receiver,
            {
              kind: 'media_unavailable',
              transferId: req.transferId,
              fileId: req.fileId,
              messageId: req.messageId,
              reason: 'too_large_for_relay',
              timestamp: Date.now(),
            },
            { direct: true }
          )
          .catch(() => {})
          .finally(() => this.cleanupTransfer(req.transferId));
        return;
      }

      void (async () => {
        try {
          const total = blob.bytes.byteLength;
          const totalChunks = Math.max(1, Math.ceil(total / CHUNK_SIZE));
          for (let i = 0; i < totalChunks; i++) {
            const slice = blob.bytes.subarray(i * CHUNK_SIZE, Math.min(total, (i + 1) * CHUNK_SIZE));
            const enc = await encryptRawAesGcm(transferKey, slice);
            await this.syncEngine.sendMediaSignal(
              receiver,
              {
                kind: 'media_chunk',
                transferId: req.transferId,
                fileId: req.fileId,
                messageId: req.messageId,
                index: i,
                totalChunks,
                fileName: blob.fileName,
                mimeType: blob.mimeType,
                nonce: enc.nonce,
                ciphertext: enc.ciphertext,
                transferKeyB64: i === 0 ? transferKeyB64 : undefined,
                timestamp: Date.now(),
              },
              { direct: true }
            );
            this.onProgress(req.messageId, Math.round(((i + 1) / totalChunks) * 100));
          }
        } catch {
          // Cleanly abort fallback stream on transient network drop; receiver can re-tap to retry
        } finally {
          this.cleanupTransfer(req.transferId);
        }
      })();
    };

    tx.fallbackTimer = window.setTimeout(startRelayFallback, P2P_FALLBACK_TIMEOUT_MS);

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') {
        startRelayFallback();
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        startRelayFallback();
      } else if (pc.connectionState === 'closed') {
        if (tx.streamingStarted) this.cleanupTransfer(req.transferId);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    await this.syncEngine.sendMediaSignal(receiver, {
      kind: 'media_webrtc_offer',
      transferId: req.transferId,
      fileId: req.fileId,
      messageId: req.messageId,
      sdp: offer.sdp || '',
      transferKeyB64,
      timestamp: Date.now(),
    });
  }

  private async handleIncomingOffer(
    sender: ContactRecord,
    offer: Extract<MediaSignal, { kind: 'media_webrtc_offer' }>
  ): Promise<void> {
    // Calls-only TURN policy: file transfers never consume TURN bandwidth
    const pc = new RTCPeerConnection({ iceServers: FREE_STUN_ICE_SERVERS });
    const transferKey = fromBase64(offer.transferKeyB64);

    const preQueuedIce = this.earlyIce.get(offer.transferId) ?? [];
    this.earlyIce.delete(offer.transferId);

    const tx: ActiveTransfer = {
      transferId: offer.transferId,
      fileId: offer.fileId,
      messageId: offer.messageId,
      peer: sender,
      pc,
      queuedIce: preQueuedIce,
      transferKey,
    };
    this.transfers.set(offer.transferId, tx);
    this.clearRequestTimer(offer.messageId);
    this.onMediaError?.(sender.userId, offer.messageId, null);

    await updateMessageMediaState(offer.messageId, 'transferring');
    this.onMediaUpdated(sender.userId, offer.messageId);

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        void this.syncEngine
          .sendMediaSignal(sender, {
            kind: 'media_webrtc_ice',
            transferId: offer.transferId,
            candidate: e.candidate.toJSON(),
            timestamp: Date.now(),
          })
          .catch(() => {});
      }
    };

    pc.ondatachannel = (event) => {
      const channel = event.channel;
      channel.binaryType = 'arraybuffer';
      const chunks: Uint8Array[] = [];
      let expectedTotalChunks = 1;
      let fileName = 'attachment';
      let mimeType = 'application/octet-stream';
      let chain = Promise.resolve();

      channel.onmessage = (msgEvent) => {
        chain = chain
          .then(async () => {
            if (typeof msgEvent.data === 'string') {
              const ctrl = JSON.parse(msgEvent.data) as {
                type: string;
                fileName?: string;
                mimeType?: string;
                totalChunks?: number;
              };
              if (ctrl.type === 'meta') {
                fileName = ctrl.fileName || fileName;
                mimeType = ctrl.mimeType || mimeType;
                expectedTotalChunks = Math.max(1, ctrl.totalChunks || 1);
              } else if (ctrl.type === 'done') {
                const fullBytes = concatBytes(...chunks);
                const msg = await getMessageById(offer.messageId);
                if (msg?.media?.sha256) {
                  const actualHash = await sha256Hex(fullBytes);
                  if (actualHash !== msg.media.sha256) {
                    await updateMessageMediaState(offer.messageId, 'failed');
                    this.onMediaUpdated(sender.userId, offer.messageId);
                    this.cleanupTransfer(offer.transferId);
                    return;
                  }
                }
                await saveLocalMediaBlob({
                  fileId: offer.fileId,
                  fileName,
                  mimeType: resolveMediaMimeType(mimeType, fileName),
                  bytes: fullBytes,
                });
                await updateMessageMediaState(offer.messageId, 'downloaded');
                this.inFlightMessageIds.delete(offer.messageId);
                this.onProgress(offer.messageId, 100);
                this.onMediaUpdated(sender.userId, offer.messageId);

                await this.syncEngine
                  .sendMediaSignal(sender, {
                    kind: 'media_ack',
                    fileId: offer.fileId,
                    messageId: offer.messageId,
                    timestamp: Date.now(),
                  })
                  .catch(() => {});

                this.cleanupTransfer(offer.transferId);
              }
              return;
            }

            const raw = new Uint8Array(msgEvent.data as ArrayBuffer);
            if (raw.byteLength <= 12) return;
            const nonce = toBase64(raw.subarray(0, 12));
            const ciphertext = toBase64(raw.subarray(12));
            const plain = await decryptRawAesGcm(transferKey, { nonce, ciphertext });
            chunks.push(plain);
            this.onProgress(
              offer.messageId,
              Math.min(99, Math.round((chunks.length / expectedTotalChunks) * 100))
            );
          })
          .catch(() => {
            void updateMessageMediaState(offer.messageId, 'failed');
            this.onMediaUpdated(sender.userId, offer.messageId);
            this.cleanupTransfer(offer.transferId);
          });
      };
    };

    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    for (const cand of tx.queuedIce) {
      await pc.addIceCandidate(cand).catch(() => {});
    }
    tx.queuedIce = [];

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    await this.syncEngine.sendMediaSignal(sender, {
      kind: 'media_webrtc_answer',
      transferId: offer.transferId,
      sdp: answer.sdp || '',
      timestamp: Date.now(),
    });
  }

  private async handleIncomingRelayChunk(
    sender: ContactRecord,
    chunk: Extract<MediaSignal, { kind: 'media_chunk' }>
  ): Promise<void> {
    let buf = this.relayBuffers.get(chunk.transferId);
    if (!buf) {
      const tx = this.transfers.get(chunk.transferId);
      const key =
        tx?.transferKey ?? (chunk.transferKeyB64 ? fromBase64(chunk.transferKeyB64) : undefined);
      if (!key) return;
      buf = {
        fileId: chunk.fileId,
        messageId: chunk.messageId,
        fileName: chunk.fileName,
        mimeType: chunk.mimeType,
        totalChunks: Math.max(1, chunk.totalChunks),
        transferKey: key,
        chunks: new Map<number, Uint8Array>(),
      };
      this.relayBuffers.set(chunk.transferId, buf);
      this.clearRequestTimer(chunk.messageId);
      this.onMediaError?.(sender.userId, chunk.messageId, null);
      await updateMessageMediaState(chunk.messageId, 'transferring');
      this.onMediaUpdated(sender.userId, chunk.messageId);
    }

    try {
      const plain = await decryptRawAesGcm(buf.transferKey, {
        nonce: chunk.nonce,
        ciphertext: chunk.ciphertext,
      });
      buf.chunks.set(chunk.index, plain);
      this.onProgress(
        chunk.messageId,
        Math.min(99, Math.round((buf.chunks.size / buf.totalChunks) * 100))
      );

      if (buf.chunks.size >= buf.totalChunks) {
        const ordered: Uint8Array[] = [];
        for (let i = 0; i < buf.totalChunks; i++) {
          const part = buf.chunks.get(i);
          if (!part) return;
          ordered.push(part);
        }
        const fullBytes = concatBytes(...ordered);
        const msg = await getMessageById(chunk.messageId);
        if (msg?.media?.sha256) {
          const actualHash = await sha256Hex(fullBytes);
          if (actualHash !== msg.media.sha256) {
            await updateMessageMediaState(chunk.messageId, 'failed');
            this.onMediaUpdated(sender.userId, chunk.messageId);
            this.relayBuffers.delete(chunk.transferId);
            this.cleanupTransfer(chunk.transferId);
            return;
          }
        }
        await saveLocalMediaBlob({
          fileId: chunk.fileId,
          fileName: buf.fileName,
          mimeType: resolveMediaMimeType(buf.mimeType, buf.fileName),
          bytes: fullBytes,
        });
        await updateMessageMediaState(chunk.messageId, 'downloaded');
        this.inFlightMessageIds.delete(chunk.messageId);
        this.onProgress(chunk.messageId, 100);
        this.onMediaUpdated(sender.userId, chunk.messageId);

        await this.syncEngine
          .sendMediaSignal(sender, {
            kind: 'media_ack',
            fileId: chunk.fileId,
            messageId: chunk.messageId,
            timestamp: Date.now(),
          })
          .catch(() => {});

        this.relayBuffers.delete(chunk.transferId);
        this.cleanupTransfer(chunk.transferId);
      }
    } catch {
      this.inFlightMessageIds.delete(chunk.messageId);
      await updateMessageMediaState(chunk.messageId, 'failed');
      this.onMediaUpdated(sender.userId, chunk.messageId);
      this.relayBuffers.delete(chunk.transferId);
      this.cleanupTransfer(chunk.transferId);
    }
  }

  private cleanupTransfer(transferId: string): void {
    const tx = this.transfers.get(transferId);
    if (!tx) return;
    if (tx.fallbackTimer) window.clearTimeout(tx.fallbackTimer);
    this.inFlightMessageIds.delete(tx.messageId);
    try {
      tx.pc.close();
    } catch {
      // Ignore
    }
    this.transfers.delete(transferId);
    this.earlyIce.delete(transferId);
  }
}
