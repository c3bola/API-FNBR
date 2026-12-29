import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true } as dotenv.DotenvConfigOptions);

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Defina ${name} no .env do image-worker.`);
  return value;
}

const origin = (value: string) => value.replace(/\/+$/, '');

const DEFAULT_ALLOWED_HOSTS = ['itemshop.gg', 'cdn.source.gs', 'rl-cdn.psyonix.com', 'fortnite-api.com', 'cdn.fortnite-api.com'];

export const env = {
  database: {
    host: required('DB_HOST'),
    port: Number(process.env.DB_PORT || 5432),
    user: required('DB_USER'),
    password: process.env.DB_PASSWORD,
    database: required('DB_NAME'),
  },
  apiOrigin: origin(process.env.API_ORIGIN || 'http://127.0.0.1:3010'),
  gatewayUrl: origin(process.env.GATEWAY_URL || 'http://127.0.0.1:3015'),
  gatewaySecret: required('GATEWAY_SECRET'),
  allowedHosts: new Set([
    ...DEFAULT_ALLOWED_HOSTS,
    ...(process.env.IMAGE_ALLOWED_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean),
  ]),
  concurrency: Math.min(8, Math.max(1, Number(process.env.WORKER_CONCURRENCY) || 1)),
  externalFonts: process.env.EXTERNAL_FONTS || '',
};
