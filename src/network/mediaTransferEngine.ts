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
import { fetchTurnCredentials } from './relayClient';
import type { FederatedSyncEngine } from './syncEngine';

const CHUNK_SIZE = 48 * 1024; // 48 KB encrypted chunks over WebRTC DataChannel
const MAX_MEDIA_FILE_BYTES = 50 * 1024 * 1024; // 50 MB sender-hosted limit (0 bytes on Worker!)

export type MediaSignal = Extract<
  DecryptedEnvelopeContent,
  {
    kind:
      | 'media_request'
      | 'media_webrtc_offer'
      | 'media_webrtc_answer'
      | 'media_webrtc_ice'
      | 'media_ack';
  }
>;

interface ActiveTransfer {
  transferId: string;
  fileId: string;
  messageId: string;
  peer: ContactRecord;
  pc: RTCPeerConnection;
  queuedIce: RTCIceCandidateInit[];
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

  private transfers = new Map<string, ActiveTransfer>();

  constructor(params: {
    homeRelayUrl: string;
    localDevice: LocalDeviceSecrets;
    syncEngine: FederatedSyncEngine;
    onProgress: (messageId: string, pct: number) => void;
    onMediaUpdated: (peerUserId: string, messageId: string) => void;
  }) {
    this.homeRelayUrl = params.homeRelayUrl;
    this.localDevice = params.localDevice;
    this.syncEngine = params.syncEngine;
    this.onProgress = params.onProgress;
    this.onMediaUpdated = params.onMediaUpdated;
  }

  public stopAll(): void {
    for (const t of this.transfers.values()) {
      try {
        t.pc.close();
      } catch {
        // Ignore
      }
    }
    this.transfers.clear();
  }

  /**
   * Sender side: stores full encrypted file ONLY on sender's own device (IndexedDB)
   * and sends a tiny metadata offer through the Home Worker blind dropbox.
   */
  public async prepareOutgoingFile(file: File): Promise<{
    fileId: string;
    fileName: string;
    mimeType: string;
    size: number;
    sha256: string;
    thumbDataUrl?: string;
  }> {
    if (file.size > MAX_MEDIA_FILE_BYTES) {
      throw new Error('Files up to 50 MB are supported.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = await sha256Hex(bytes);
    const fileId = `med_${Date.now()}_${toHex(randomBytes(6))}`;
    const thumbDataUrl = await generateImageThumbnail(file);

    await saveLocalMediaBlob({
      fileId,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      bytes,
    });

    return {
      fileId,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      sha256: hash,
      thumbDataUrl,
    };
  }

  /**
   * Receiver side: sends an encrypted on-demand request to the sender's device.
   * If sender is online, streaming begins immediately; if offline, sender responds on wake.
   */
  public async requestMediaFromSender(
    contact: ContactRecord,
    messageId: string,
    fileId: string
  ): Promise<void> {
    const transferId = `tx_${Date.now()}_${toHex(randomBytes(5))}`;
    await updateMessageMediaState(messageId, 'requested');
    this.onMediaUpdated(contact.userId, messageId);

    await this.syncEngine.sendMediaSignal(contact, {
      kind: 'media_request',
      transferId,
      fileId,
      messageId,
      timestamp: Date.now(),
    });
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
      if (!tx) return;
      if (tx.pc.remoteDescription) {
        await tx.pc.addIceCandidate(signal.candidate).catch(() => {});
      } else {
        tx.queuedIce.push(signal.candidate);
      }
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
    if (!blob) return;

    const turn = await fetchTurnCredentials(this.homeRelayUrl, this.localDevice);
    const pc = new RTCPeerConnection({ iceServers: turn.iceServers });
    const transferKey = randomBytes(32);
    const transferKeyB64 = toBase64(transferKey);

    const tx: ActiveTransfer = {
      transferId: req.transferId,
      fileId: req.fileId,
      messageId: req.messageId,
      peer: receiver,
      pc,
      queuedIce: [],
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

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.cleanupTransfer(req.transferId);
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
    const turn = await fetchTurnCredentials(this.homeRelayUrl, this.localDevice);
    const pc = new RTCPeerConnection({ iceServers: turn.iceServers });
    const transferKey = fromBase64(offer.transferKeyB64);

    const tx: ActiveTransfer = {
      transferId: offer.transferId,
      fileId: offer.fileId,
      messageId: offer.messageId,
      peer: sender,
      pc,
      queuedIce: [],
    };
    this.transfers.set(offer.transferId, tx);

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
                  mimeType,
                  bytes: fullBytes,
                });
                await updateMessageMediaState(offer.messageId, 'downloaded');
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

  private cleanupTransfer(transferId: string): void {
    const tx = this.transfers.get(transferId);
    if (!tx) return;
    try {
      tx.pc.close();
    } catch {
      // Ignore
    }
    this.transfers.delete(transferId);
  }
}
