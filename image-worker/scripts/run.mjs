// Executa o Node com os argumentos recebidos. No Windows, o canvas só enxerga fontes fora do sistema se estas variáveis
// existirem antes de o processo nascer, por isso não basta defini-las no código.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32' ? {
  PANGOCAIRO_BACKEND: 'fontconfig',
  FONTCONFIG_FILE: fileURLToPath(new URL('../assets/windows-fonts.conf', import.meta.url)).replaceAll('\\', '/'),
} : {};
const child = spawn(process.execPath, process.argv.slice(2), { stdio: 'inherit', env: { ...windows, ...process.env } });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 1));
