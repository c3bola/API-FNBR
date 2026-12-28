import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface AppVersion { version: string; commit: string | null }

const read = (file: string): Partial<AppVersion> => JSON.parse(readFileSync(path.join(__dirname, '..', file), 'utf8'));

/** O que está rodando: `dist/version.json`, gravado pelo build. Em desenvolvimento ele não existe, e fica só a versão. */
function load(): AppVersion {
  try {
    const { version, commit } = read('version.json');
    if (version) return { version, commit: commit ?? null };
  } catch { /* Rodando sem o build. */ }
  return { version: read('../package.json').version ?? '0.0.0', commit: null };
}

export const appVersion = load();
