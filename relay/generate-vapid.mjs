#!/usr/bin/env node
/**
 * Zero-dependency VAPID (P-256) keypair generator for MeshVault Federated Relays.
 * Run: `node relay/generate-vapid.mjs`
 */
import crypto from 'node:crypto';

const ecdh = crypto.createECDH('prime256v1');
ecdh.generateKeys();

const publicKey = ecdh.getPublicKey().toString('base64url');
const privateKey = ecdh.getPrivateKey().toString('base64url');

console.log('\nMeshVault VAPID Keypair Generated (save private key as Cloudflare Worker secret):\n');
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}\n`);
console.log('Set on your Cloudflare Worker with:');
console.log('  cd relay');
console.log(`  echo "${publicKey}" | npx wrangler secret put VAPID_PUBLIC_KEY`);
console.log(`  echo "${privateKey}" | npx wrangler secret put VAPID_PRIVATE_KEY`);
console.log('  echo "mailto:admin@your-domain.com" | npx wrangler secret put VAPID_SUBJECT\n');
