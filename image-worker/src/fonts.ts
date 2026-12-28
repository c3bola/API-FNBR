import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, registerFont } from 'canvas';
import { env, ROOT } from './env.js';

export const DEFAULT_FONT = 'Lilita One';
const families = new Set<string>();
/** Fontes livres (OFL) dos álbuns do FortCards e da loja do Rocket League. */
const FREE_FONTS = [
  { file: 'BarlowCondensed-BoldItalic.ttf', family: 'Barlow Condensed', weight: 'bold', style: 'italic' },
  { file: 'Lato-Regular.ttf', family: 'Lato' }, { file: 'Lato-Bold.ttf', family: 'Lato', weight: 'bold' },
  { file: 'Kanit-BoldItalic.ttf', family: 'Kanit', weight: 'bold', style: 'italic' },
  { file: 'FiraSansCondensed-MediumItalic.ttf', family: 'Fira Sans Condensed', style: 'italic' },
];

/** Onde a Burbank pode estar: junto do worker ou instalada no servidor, com o nome que o arquivo tiver. */
function findBurbank(): string | undefined {
  const bundled = path.join(ROOT, 'assets/fonts/Burbank.ttf');
  if (fs.existsSync(bundled)) return bundled;
  const home = os.homedir();
  const folders = process.platform === 'win32'
    ? [path.join(process.env.WINDIR ?? 'C:/Windows', 'Fonts'), path.join(process.env.LOCALAPPDATA ?? home, 'Microsoft/Windows/Fonts')]
    : ['/usr/share/fonts', '/usr/local/share/fonts', path.join(home, '.fonts'), path.join(home, '.local/share/fonts')];
  for (const folder of folders) {
    let files: string[] = [];
    try { files = fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }); } catch { continue; }
    const file = files.find((name) => /^bur(bank|bark).*\.(ttf|otf)$/i.test(path.basename(name)));
    if (file) return path.join(folder, file);
  }
  return undefined;
}

/** Precisa rodar antes do primeiro canvas: o node-canvas ignora fontes registradas depois. */
export function registerFonts(): void {
  registerFont(path.join(ROOT, 'assets/fonts/LilitaOne-Regular.ttf'), { family: DEFAULT_FONT });
  families.add(DEFAULT_FONT);
  for (const { file, ...face } of FREE_FONTS) {
    registerFont(path.join(ROOT, 'assets/fonts', file), face);
    families.add(face.family);
  }
  const burbank = findBurbank();
  if (burbank) {
    registerFont(burbank, { family: 'Burbank' });
    families.add('Burbank');
  } else {
    console.warn('[Fontes] Burbank não encontrada: os modelos que a usam saem em Lilita One. Instale-a no servidor ou coloque-a em assets/fonts/Burbank.ttf.');
  }
  for (const entry of env.externalFonts.split(';').map((item) => item.trim()).filter(Boolean)) {
    const [family, file] = entry.split('=').map((part) => part.trim());
    const location = path.resolve(ROOT, file ?? '');
    if (!family || !file || !fs.existsSync(location)) {
      console.warn('[Fontes] Entrada ignorada em EXTERNAL_FONTS.', { entry });
      continue;
    }
    registerFont(location, { family });
    families.add(family);
  }
}

/** Sem a fonte, o canvas usa uma genérica e só avisa no console: os cards sairiam errados sem ninguém perceber. */
export function checkFonts(): void {
  const context = createCanvas(1, 1).getContext('2d');
  const width = (font: string) => {
    context.font = font;
    return context.measureText('Elementais WM 123').width;
  };
  const generic = width('100px "Fonte Inexistente"');
  const broken = [...families].filter((family) => width(`100px "${family}"`) === generic);
  if (broken.length) throw new Error(`O canvas não conseguiu usar a fonte: ${broken.join(', ')}. No Windows, inicie com "npm start".`);
}

/** Uma fonte que não está instalada cairia numa genérica do sistema, diferente em cada servidor. */
export function availableFont(family: unknown): string {
  return typeof family === 'string' && families.has(family) ? family : DEFAULT_FONT;
}
