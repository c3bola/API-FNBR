import { env } from './env.js';
import { checkFonts, registerFonts } from './fonts.js';

registerFonts();
checkFonts();
// Só depois das fontes: importar o worker carrega o Fabric, que já cria canvas.
const { Worker } = await import('./worker.js');
const worker = new Worker();
worker.start();
console.log('[Worker] Aguardando imagens para desenhar.', { concurrency: env.concurrency, gateway: env.gatewayUrl, api: env.apiOrigin });

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.log('[Worker] Encerrando depois do trabalho atual.');
    void worker.stop().then(() => process.exit(0), () => process.exit(1));
  });
}
