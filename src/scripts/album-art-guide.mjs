// Refaz docs/album-artes a partir das posições que as páginas do álbum usam de verdade. Precisa da API compilada e do
// image-worker instalado; rode por `npm run album:art-guide`, que prepara as fontes antes de o canvas carregar.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { createCanvas } = createRequire(new URL('../../image-worker/package.json', import.meta.url))('canvas');
const fortcards = (name) => require(`../dist/modules/fortcards/fortcards.story-${name}.js`);
const { PAGE, seedCanvas, slotsOf } = fortcards('pages');
const STORIES = ['chapter1', 'chapter2', 'chapter3', 'chapter4', 'chapter5', 'chapter6', 'chapter7', 'loop'].map((name) => Object.values(fortcards(name))[0]);
const OUTPUT = new URL('../../docs/album-artes/', import.meta.url);
const FOLD = { x: 828, y: 0, w: 144, h: PAGE.height };
const MARGIN = 40;

/** Os textos que têm caixa própria no guia. O traço dourado acompanha a chamada. */
const TEXTS = { Temporada: 'Chamada', Chamada: 'Chamada', Título: 'Título', 'Título, segunda linha': 'Título, 2ª linha', História: 'Texto da história', Resumo: 'Resumo',
  'Número da esquerda': 'Nº da página', Cenário: 'Nome do cenário', Capítulo: 'Capítulo', 'Número da direita': 'Nº da página' };

const pen = createCanvas(1, 1).getContext('2d');
/** O título da capa tem uma caixa bem maior que as palavras: a sobra é cenário à vista. */
function coverWidth({ text, fontSize, width }) {
  pen.font = `italic bold ${fontSize}px "Barlow Condensed"`;
  return Math.min(width, Math.ceil(pen.measureText(text).width / 10) * 10 + 20);
}

function boxesOf(canvas, isCover) {
  return canvas.objects.filter((node) => node.type.toLowerCase() === 'textbox' && TEXTS[node.customName]).map((node) => {
    const lines = node.customName === 'História' ? node.maxLines : 1;
    const h = Math.round(node.fontSize * (lines > 1 ? 1.31 : 1.15) * lines);
    return { name: TEXTS[node.customName], x: node.left, y: node.originY === 'bottom' ? node.top - h : node.top, w: isCover && node.customName.startsWith('Título') ? coverWidth(node) : node.width, h };
  });
}

/** A caixa que serve a todas as páginas do mesmo guia, porque o tamanho da letra muda de uma para outra. */
const join = (a, b) => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { name: a.name, x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** O maior retângulo sem texto nem figurinha em cada metade (na capa, que não tem dobra, um só): é onde o assunto da cena aparece inteiro. */
function freeAreas(taken, isCover) {
  const step = 10;
  const blocked = (isCover ? taken : [...taken, FOLD]).map(({ x, y, w, h }) => ({ x: x - 16, y: y - 16, r: x + w + 16, b: y + h + 16 }));
  const halves = isCover ? [[MARGIN, PAGE.width - MARGIN, 'Capa']] : [[MARGIN, 820, 'Página esquerda'], [980, PAGE.width - MARGIN, 'Página direita']];
  return halves.flatMap(([from, to, side]) => {
    const columns = Math.floor((to - from) / step);
    const heights = Array(columns).fill(0);
    let best = { area: 0 };
    for (let y = MARGIN; y + step <= PAGE.height - 90; y += step) {
      for (let column = 0; column < columns; column++) {
        const x = from + column * step;
        heights[column] = blocked.some((box) => x < box.r && x + step > box.x && y < box.b && y + step > box.y) ? 0 : heights[column] + step;
      }
      for (let start = 0; start < columns; start++) {
        for (let end = start, low = Infinity; end < columns && heights[end]; end++) {
          low = Math.min(low, heights[end]);
          const w = (end - start + 1) * step;
          if (w >= 130 && low >= 130 && w * low > best.area) best = { area: w * low, name: side, x: from + start * step, y: y + step - low, w, h: low };
        }
      }
    }
    return best.area ? [best] : [];
  });
}

const guideName = ({ layout, slots }) => slots ? `${layout}-${slots}` : layout;
const guides = new Map();
for (const story of STORIES) {
  for (const page of story.pages) {
    const name = guideName(page);
    const isCover = page.layout === 'capa';
    const canvas = seedCanvas(story, page, { reference: '', width: PAGE.width, height: PAGE.height });
    const texts = boxesOf(canvas, isCover);
    const known = guides.get(name);
    guides.set(name, {
      layout: page.layout, uses: (known?.uses ?? 0) + 1, texts: known ? known.texts.map((box, index) => texts[index] ? join(box, texts[index]) : box).concat(texts.slice(known.texts.length)) : texts,
      slots: slotsOf(canvas).map(({ x, y, w, h }) => ({ x: Math.round(x), y: Math.round(y), w, h })).sort((a, b) => a.y - b.y || a.x - b.x),
    });
  }
}

for (const guide of guides.values()) guide.free = freeAreas([...guide.texts, ...guide.slots], guide.layout === 'capa');

function draw({ texts, slots, free, layout }) {
  const canvas = createCanvas(PAGE.width, PAGE.height);
  const context = canvas.getContext('2d');
  const label = (lines, x, y, size, color) => {
    context.fillStyle = color;
    lines.forEach((line, index) => { context.font = `bold ${size}px Lato`; context.fillText(line, x, y + index * size * 1.25); });
  };
  const box = ({ x, y, w, h }, fill, stroke) => {
    context.fillStyle = fill; context.fillRect(x, y, w, h);
    context.strokeStyle = stroke; context.lineWidth = 3; context.strokeRect(x, y, w, h);
  };
  context.fillStyle = '#3b4454'; context.fillRect(0, 0, PAGE.width, PAGE.height);
  if (layout !== 'capa') {
    context.fillStyle = 'rgba(0,0,0,.35)'; context.fillRect(FOLD.x, FOLD.y, FOLD.w, FOLD.h);
    context.fillStyle = '#ffffff'; context.fillRect(899, 0, 2, PAGE.height);
  }
  for (const area of free) { box(area, 'rgba(46,204,113,.45)', '#2ecc71'); label([...(area.w < 260 ? ['ASSUNTO'] : ['ASSUNTO DA CENA']), ...(area.w < 200 ? [`x ${area.x}`, `y ${area.y}`] : [`x ${area.x}  y ${area.y}`]), `${area.w} × ${area.h}`], area.x + 14, area.y + 32, 22, '#ffffff'); }
  slots.forEach((slot, index) => { box(slot, '#2f6fde', '#ffffff'); label([`FIGURINHA ${index + 1}`, `x ${slot.x}`, `y ${slot.y}`, `${Math.round(slot.w)} × ${Math.round(slot.h)}`], slot.x + 12, slot.y + 34, 20, '#ffffff'); });
  for (const text of texts) {
    box(text, '#e0a800', '#ffffff');
    const place = `x ${text.x}  y ${text.y}  ${text.w} × ${text.h}`;
    const small = text.h < 60;
    label(text.w < 100 ? ['Nº'] : small ? [`${text.name.toUpperCase()}   ${place}`] : [text.name.toUpperCase(), place], text.x + 8, text.y + (small ? text.h / 2 + 6 : 36), small ? 17 : 24, '#1a1300');
  }
  return canvas.toBuffer('image/png');
}

const corner = ({ x, y, w, h }) => `${x} | ${y} | ${Math.round(w)} | ${Math.round(h)}`;
const spot = ({ name, x, y, w, h }) => `${name.toLowerCase()}, de x ${x} a ${x + w} e de y ${y} a ${y + h}`;
const link = (name) => `[${name}](guias/${name}.png)`;

rmSync(OUTPUT, { recursive: true, force: true });
for (const folder of ['guias/', 'paginas/']) mkdirSync(new URL(folder, OUTPUT), { recursive: true });
const sorted = [...guides].sort(([a], [b]) => a.localeCompare(b, 'pt-BR', { numeric: true }));
for (const [name, guide] of sorted) writeFileSync(new URL(`guias/${name}.png`, OUTPUT), draw(guide));

const RULES = `Crie só a arte de fundo de uma página dupla de álbum ilustrado, na horizontal, proporção 3:2 (1800 × 1200 px).
A imagem anexada é um mapa de posições. Use-a apenas para compor: não desenhe os retângulos, as cores nem as palavras dela.
- Amarelo: o sistema escreve textos ali. Deixe o fundo calmo e escuro, com pouco detalhe e pouco contraste.
- Azul: o sistema cola figurinhas ali e cobre a arte. Continue o cenário por trás, sem nada importante.
- Verde: é a parte que fica à vista. Ponha o assunto da cena ali, inteiro.
- Faixa no centro (x de 828 a 972): é a dobra do álbum. Não ponha rosto nem objeto principal nela.
- A cena é uma só e ocupa a página inteira, de borda a borda. O cenário atravessa a dobra sem emenda.
- Mantenha a luz mais baixa na faixa de baixo e atrás dos textos.
Não inclua textos, letras, números, logotipos, marcas-d'água, molduras, cartas, quadros vazios, bordas nem margens.`;

writeFileSync(new URL('README.md', OUTPUT), `# Artes das páginas do álbum ilustrado

> Arquivo gerado por \`npm run album:art-guide\`, a partir das posições originais das páginas. Não edite à mão. Uma página que teve os textos ou os cards movidos no Fabric do painel não segue mais estas medidas.

A arte é só o fundo da página. O sistema acrescenta por cima as sombras, a dobra, os textos e as figurinhas.

## Medidas do arquivo

| Item | Valor |
|---|---|
| Tamanho da página dupla | **${PAGE.width} × ${PAGE.height} px**, na horizontal |
| Proporção | **3:2** |
| Tamanho recomendado | 3600 × 2400 px, ou o maior 3:2 que a IA gerar |
| Tamanho mínimo | 1800 × 1200 px. Menor que isso também funciona (1536 × 1024, por exemplo), mas é ampliado e perde nitidez |
| Outra proporção | É cortada nas bordas, a partir do centro, e as posições deixam de bater |
| Formato | PNG, JPEG ou WebP, até 10 MB e 8192 px de lado |
| Página esquerda e direita | x de 0 a 900 e x de 900 a 1800 |
| Dobra | x de 828 a 972, na altura toda. A capa não tem dobra |

As coordenadas são em pixels de uma imagem de 1800 × 1200, contadas do canto de cima à esquerda. **x** e **y** são o canto de cima à esquerda de cada caixa. Numa imagem de 3600 × 2400, multiplique tudo por 2.

## Como usar com a IA de imagens

1. Em [páginas](#páginas-de-cada-álbum), abra o álbum e ache a página. Ela diz qual guia usar e traz a descrição da cena.
2. Anexe a imagem do guia (\`guias/….png\`).
3. Cole as instruções fixas abaixo e, depois delas, o texto da página.
4. Confira o resultado: 3:2, sem letras e com o assunto fora do amarelo, do azul e da dobra.
5. No painel, abra **FortCards > Fabric do álbum**, escolha a página, clique no balde ("Fundo do card") e em **Enviar imagem**. Salve e publique.

### Instruções fixas

\`\`\`text
${RULES}
\`\`\`

## Guias

Cada guia é uma imagem de 1800 × 1200 com as caixas desenhadas. Páginas com a mesma arrumação usam o mesmo guia.

| Guia | Figurinhas | Páginas que usam |
|---|---|---|
${sorted.map(([name, { slots, uses }]) => `| ${link(name)} | ${slots.length || 'nenhuma'} | ${uses} |`).join('\n')}

## Coordenadas

As caixas dos textos têm o tamanho máximo que o texto pode ocupar.
${sorted.map(([name, { texts, slots, free }]) => `
### ${name}

| Caixa | x | y | Largura | Altura |
|---|---|---|---|---|
${[...free.map((area) => `| **Assunto da cena**, ${area.name.toLowerCase()} | ${corner(area)} |`), ...texts.map((text) => `| ${text.name} | ${corner(text)} |`),
    ...slots.map((slot, index) => `| Figurinha ${index + 1} | ${corner(slot)} |`)].join('\n')}
`).join('')}
## Páginas de cada álbum

${STORIES.map((story) => `- [${story.chapterLabel}: ${story.title}](paginas/${story.code}.md), ${story.pages.length} páginas`).join('\n')}
`);

for (const story of STORIES) {
  const owners = new Map();
  for (const page of story.pages) owners.set(page.art, [...owners.get(page.art) ?? [], page.title]);
  writeFileSync(new URL(`paginas/${story.code}.md`, OUTPUT), `# ${story.chapterLabel}: ${story.title}

> Arquivo gerado por \`npm run album:art-guide\`. As medidas e as instruções fixas estão no [README](../README.md).
${story.pages.map((page, index) => {
    const name = guideName(page);
    const { free } = guides.get(name);
    const shared = owners.get(page.art).filter((title) => title !== page.title);
    return `
## ${index}. ${page.title}

Guia: [${name}](../guias/${name}.png). Arte atual: \`cena-${String(page.art).padStart(2, '0')}.webp\`${page.mirror ? ', espelhada' : ''}${shared.length ? `, a mesma de ${shared.map((title) => `"${title}"`).join(', ')}` : ''}.

\`\`\`text
${page.layout === 'capa' ? `Cena: capa do álbum "${story.title}". ${story.description}` : `Cena: ${page.scene}${page.season ? ` (Fortnite, ${story.chapterLabel}, Temporada ${page.season})` : ' (Fortnite)'}.
O que acontece: ${page.story}`}
${free.length ? `Ponha o assunto em: ${free.map(spot).join('; ou ')}.` : 'As figurinhas ocupam quase tudo: faça um cenário amplo, sem assunto principal, que se reconheça pelas frestas.'}
\`\`\`
`;
  }).join('')}`);
}
console.log(`${sorted.length} guias e ${STORIES.reduce((sum, { pages }) => sum + pages.length, 0)} páginas em ${fileURLToPath(OUTPUT)}`);
