import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSeedError, seedE2eUser } from './seed.mjs';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
const frontendIndex = path.resolve(e2eDir, '../dist/index.html');

export default async function globalSetup(): Promise<void> {
  if (!process.env.E2E_BASE_URL && !existsSync(frontendIndex)) {
    throw createSeedError(
      'Build do frontend ausente (frontend/dist/index.html). Rode "npm run build" em frontend/ antes do Playwright.',
    );
  }
  seedE2eUser();
}
