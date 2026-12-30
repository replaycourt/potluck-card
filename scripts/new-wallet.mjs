// Makes a new Solana devnet wallet. The 64-byte secret goes to stdout (pipe it
// straight into a secret store), only the public address goes to stderr.
import { generateKeyPairSync } from 'node:crypto';
import { getAddressDecoder } from '@solana/kit';

if (process.stdout.isTTY) {
  process.stderr.write('Refusing to print a secret to a terminal. Pipe it into a secret store.\n');
  process.exit(1);
}

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
process.stdout.write(JSON.stringify([...seed, ...pub]));
process.stderr.write(`address ${getAddressDecoder().decode(pub)}\n`);
