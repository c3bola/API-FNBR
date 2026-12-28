// Grava em dist/version.json a versão do package.json e o commit do build. É lido no build, e não ao iniciar,
// porque a pasta pode já ter recebido um `git pull` que ainda não foi compilado.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
let commit = null;
try { commit = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
catch { console.warn('Sem git nesta pasta: a versão fica sem o código do commit.'); }
writeFileSync(new URL('dist/version.json', root), JSON.stringify({ version, commit }));
console.log(`Versão ${version} (${commit ?? 'sem commit'})`);
