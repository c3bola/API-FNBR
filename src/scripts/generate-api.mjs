// Lê o contrato montado em /openapi-fnbr (pasta ao lado do repositório da API) e gera o que a API usa dele. Não monta o contrato.
//   contract/openapi.yaml   cópia com que esta versão da API valida as requisições
//   src/generated/{v1,fortme}   controladores e modelos do NestJS
// Cada parte só é refeita quando a entrada dela muda, então repetir é instantâneo. `--force` refaz tudo.
// Para outro lugar, defina FNBR_API_CONTRACT com o caminho do openapi.yaml; o fortme.yaml é lido da mesma pasta.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const contract = process.env.FNBR_API_CONTRACT ? resolve(process.env.FNBR_API_CONTRACT) : resolve(root, '../../openapi-fnbr/dist/openapi.yaml');
const sources = dirname(contract);
const TARGETS = [
  { name: 'v1', input: contract, apis: 'ReplayFiles:ReplayIngestion' },
  { name: 'fortme', input: join(sources, 'fortme.yaml'), apis: 'Fortme' },
];

const missing = [contract, ...TARGETS.map((target) => target.input)].find((file) => !existsSync(file));
if (missing) {
  console.error(`Contrato não encontrado em ${missing}. Rode "npm ci && npm run build" na pasta openapi-fnbr.`);
  process.exit(1);
}

mkdirSync(join(root, 'contract'), { recursive: true });
copyFileSync(contract, join(root, 'contract/openapi.yaml'));

const generator = join(root, 'node_modules/@openapitools/openapi-generator-cli/main.js');
const config = readFileSync(join(root, 'openapitools.json'), 'utf8');
const { version, storageDir } = JSON.parse(config)['generator-cli'];

/** Cada gerador é um Java próprio, com saída própria. O texto dele só aparece se falhar. */
function generate({ name, output, stamp, hash, args }) {
  rmSync(output, { recursive: true, force: true });
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [generator, 'generate', ...args, '-o', output], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { log += chunk; });
    child.on('error', fail);
    child.on('close', (status) => {
      if (status !== 0) return fail(new Error(`${log}\nA geração de src/generated/${name} falhou.`));
      writeFileSync(stamp, hash);
      console.log(`src/generated/${name}: gerado.`);
      done();
    });
  });
}

const pending = TARGETS.map(({ name, input, apis }) => {
  const output = join(root, 'src/generated', name);
  const args = ['-i', input, '-g', 'typescript-nestjs-server', '--global-property', `apis=${apis},models,supportingFiles`];
  const hash = createHash('sha256').update(readFileSync(input)).update(config).update(args.slice(2).join(' ')).digest('hex');
  return { name, output, args, hash, stamp: join(output, '.contract') };
}).filter(({ name, stamp, hash }) => {
  const isCurrent = !process.argv.includes('--force') && existsSync(stamp) && readFileSync(stamp, 'utf8') === hash;
  if (isCurrent) console.log(`src/generated/${name}: sem mudanças no contrato.`);
  return !isCurrent;
});

try {
  // O gerador roda pelo pacote instalado, nunca pelo `npx`, que baixaria do registro o que tivesse esse nome.
  if (pending.length && !existsSync(generator)) throw new Error('O gerador não está instalado. Rode "npm ci" na API.');
  // Na primeira vez, o primeiro gerador baixa o .jar; os dois juntos baixariam para o mesmo arquivo.
  const isDownloaded = existsSync(join(storageDir.replace('~', homedir()), `${version}.jar`));
  if (pending.length && !isDownloaded) await generate(pending.shift());
  await Promise.all(pending.map(generate));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
