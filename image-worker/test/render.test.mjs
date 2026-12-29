// As imagens geradas ficam em RENDER_OUTPUT_DIR, quando definido, para conferência visual.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';

Object.assign(process.env, { DB_HOST: '127.0.0.1', DB_USER: 'x', DB_NAME: 'x', GATEWAY_SECRET: 'x', IMAGE_ALLOWED_HOSTS: 'cdn.example', EXTERNAL_FONTS: 'Burbank=nao-existe.ttf' });

let server; let renderCard; let renderMosaic; let images; let canvasLibrary;
const requests = [];
const files = new Map();
const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const url = (number) => `/uploads/assets/${id(number)}`;
const save = (name, data) => process.env.RENDER_OUTPUT_DIR && fs.writeFileSync(path.join(process.env.RENDER_OUTPUT_DIR, name), data);

function picture(width, height, color) {
  const canvas = canvasLibrary.createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.beginPath();
  context.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
  context.fill();
  return canvas.toBuffer('image/png');
}
async function pixels(data) {
  const image = await canvasLibrary.loadImage(data);
  const canvas = canvasLibrary.createCanvas(image.width, image.height);
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  return { width: image.width, height: image.height, at: (x, y) => [...context.getImageData(Math.round(x), Math.round(y), 1, 1).data] };
}
const near = (actual, expected) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) <= 6), `${actual} != ${expected}`);

before(async () => {
  server = http.createServer((request, response) => {
    requests.push(request.url);
    const data = files.get(request.url);
    if (!data) { response.writeHead(404).end(); return; }
    response.writeHead(200).end(data);
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  process.env.API_ORIGIN = `http://127.0.0.1:${server.address().port}`;
  const { checkFonts, registerFonts } = await import('../dist/fonts.js');
  registerFonts();
  checkFonts();
  canvasLibrary = await import('canvas');
  ({ renderCard } = await import('../dist/card.js'));
  ({ renderMosaic } = await import('../dist/mosaic.js'));
  images = await import('../dist/images.js');
  files.set(url(1), picture(400, 200, '#ff0000'));
  files.set(url(2), picture(300, 300, '#00ff00'));
  const background = canvasLibrary.createCanvas(400, 200);
  background.getContext('2d').fillStyle = '#0000ff';
  background.getContext('2d').fillRect(0, 0, 400, 200);
  files.set(url(3), background.toBuffer('image/png'));
});
after(() => new Promise((resolve) => server.close(resolve)));

const payload = {
  fields: { 'elemental.name': 'Pato', 'elemental.category': 'Dourado', 'elemental.description': 'Uma descrição bem mais longa que o exemplo do modelo, que precisa diminuir para caber.', 'elemental.cost': '' },
  images: { 'elemental.sprite': url(1), 'elemental.background': url(3) },
};
const text = (extra) => ({ type: 'Textbox', left: 300, top: 100, originX: 'center', originY: 'center', width: 300, fontSize: 60, fill: '#ffffff', textAlign: 'center', fontFamily: 'Burbank', text: 'Exemplo', ...extra });
const template = {
  width: 600, height: 900,
  canvas: { version: '7.4.0', background: '#101010', objects: [
    { type: 'Image', src: '', width: 100, height: 100, left: 300, top: 450, originX: 'center', originY: 'center', customType: 'background_layer', bindField: 'elemental.background', imageFit: 'cover' },
    { type: 'Image', src: '', width: 300, height: 300, left: 150, top: 300, originX: 'left', originY: 'top', bindField: 'elemental.sprite' },
    { type: 'Image', src: `asset://${id(2)}`, width: 300, height: 300, scaleX: 0.2, scaleY: 0.2, left: 10, top: 10, originX: 'left', originY: 'top' },
    text({ bindField: 'elemental.name' }), text({ top: 170, fontSize: 30, bindField: 'elemental.rarity' }),
    text({ top: 750, text: 'Duas linhas de\nexemplo', fontSize: 40, bindField: 'elemental.description' }),
    text({ top: 860, bindField: 'elemental.cost', text: '999' }),
  ] },
};

test('a card keeps the template layout whatever the proportions of the artwork', async () => {
  const before = JSON.stringify(template);
  const data = await renderCard(template, payload);
  save('card.png', data);
  const image = await pixels(data);
  assert.deepEqual([image.width, image.height], [600, 900]);
  near(image.at(5, 895), [0, 0, 255, 255]);
  near(image.at(300, 450), [255, 0, 0, 255]);
  near(image.at(160, 310), [0, 0, 255, 255]);
  near(image.at(40, 40), [0, 255, 0, 255]);
  assert.equal(JSON.stringify(template), before, 'o modelo em memória não pode mudar');
  assert.deepEqual(await renderCard(template, payload), data);
  assert.equal(requests.filter((item) => item === url(1)).length, 1, 'a arte é baixada uma vez');
});

test('the colors chosen in the panel replace the original ones only in the layers of a rarity', async () => {
  const box = (left, fill, showFor) => ({ type: 'Rect', left, top: 0, originX: 'left', originY: 'top', width: 50, height: 100, fill, strokeWidth: 0, ...(showFor ? { showFor } : {}) });
  const card = { width: 100, height: 100, canvas: { version: '7.4.0', objects: [box(0, '#FF0000', ['Epic']), box(50, '#ff0000')] } };
  const drawn = await pixels(await renderCard(card, { fields: {}, images: {}, variant: 'Epic', colors: { '#ff0000': '#00ff00', '#00ff00': '#0000ff' } }));
  near(drawn.at(20, 50), [0, 255, 0, 255]);
  near(drawn.at(80, 50), [255, 0, 0, 255]);
});

test('a layer marked for some rarities is only drawn for them', async () => {
  const box = (fill, showFor) => ({ type: 'Rect', left: 50, top: 50, originX: 'center', originY: 'center', width: 100, height: 100, fill, strokeWidth: 0, ...(showFor ? { showFor } : {}) });
  const card = { width: 100, height: 100, canvas: { version: '7.4.0', objects: [box('#0000ff'), box('#ff0000', ['Epic', 'Rare']), box('#00ff00', ['LavaSeries'])] } };
  const color = async (variant) => (await pixels(await renderCard(card, { fields: {}, images: {}, variant }))).at(50, 50);
  near(await color('Rare'), [255, 0, 0, 255]);
  near(await color('LavaSeries'), [0, 255, 0, 255]);
  near(await color('Common'), [0, 0, 255, 255]);
  near(await color(undefined), [0, 0, 255, 255]);
  const jpeg = await renderCard(card, { fields: {}, images: {}, variant: 'Rare' }, 'jpeg');
  assert.deepEqual([...jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
});

test('a layer that depends on a field leaves with it', async () => {
  const box = (fill, showIf) => ({ type: 'Rect', left: 50, top: 50, originX: 'center', originY: 'center', width: 100, height: 100, fill, strokeWidth: 0, showIf });
  const card = { width: 100, height: 100, canvas: { version: '7.4.0', objects: [box('#0000ff'), box('#ff0000', 'combo.pet')] } };
  const color = async (payload) => (await pixels(await renderCard(card, { fields: {}, images: {}, ...payload }))).at(50, 50);
  near(await color({}), [0, 0, 255, 255]);
  near(await color({ images: { 'combo.pet': null } }), [0, 0, 255, 255]);
  near(await color({ fields: { 'combo.pet': 'Ossinho' } }), [255, 0, 0, 255]);
});

test('missing optional data leaves the card standing, and a lost sprite is a permanent failure', async () => {
  const data = await renderCard(template, { fields: {}, images: { 'elemental.sprite': url(1), 'elemental.background': null } });
  near((await pixels(data)).at(5, 895), [16, 16, 16, 255]);
  await assert.rejects(renderCard(template, { ...payload, images: { 'elemental.sprite': url(99) } }), /não existe mais/);
});

test('a layer with its own line limit shrinks the text only when it does not fit', async () => {
  const story = 'A ilha acorda com neve por todos os lados e ninguém sabe de onde ela veio nesta manhã.';
  const bottom = async (maxLines) => {
    const card = { width: 400, height: 400, canvas: { version: '7.4.0', background: '#000000', objects: [text({ left: 200, top: 0, originY: 'top', width: 360, fontSize: 40, text: 'Curto', bindField: 'elemental.name', maxLines })] } };
    const image = await pixels(await renderCard(card, { fields: { 'elemental.name': story }, images: {} }));
    for (let y = 399; y > 0; y--) for (let x = 0; x < 400; x += 2) if (image.at(x, y)[0] > 128) return y;
    return 0;
  };
  const [one, eight] = [await bottom(1), await bottom(8)];
  assert.ok(one < 60, `sem espaço, o texto diminui até caber em uma linha (${one})`);
  assert.ok(eight > one * 2, `com espaço, ele quebra em várias linhas (${eight})`);
});

test('images are only downloaded from the API or from allowed sites', async () => {
  for (const address of ['http://169.254.169.254/latest', 'https://evil.example/a.png', 'file:///etc/passwd', '/api/v1/members', '/uploads/../api/v1/x', '//evil.example/uploads/a']) {
    await assert.rejects(images.imageData(address), /permitido|IMAGE_ALLOWED_HOSTS/, address);
  }
});

test('WebP artwork is converted', async () => {
  files.set(url(7), Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64'));
  const picture = await images.loadPicture(url(7));
  assert.deepEqual([picture.width, picture.height], [1, 1]);
});

const theme = { backgroundDarken: 5, gradientIntensity: 90, missingDarken: 20, missingOpacity: 0.4, finalScale: 1, spriteScale: 0.85, margin: 50, itemGap: 15, categoryGap: 35, rowGap: 15, paddingLeft: 15, paddingRight: 20, maxColumns: 12 };
const band = (name, color, count) => ({
  name, cardColor: color, panelColor: color, borderColor: color, progressColor: color,
  items: Array.from({ length: count }, (_, index) => ({ imageUrl: index % 5 === 4 ? url(98) : url(1 + (index % 2)), isOwned: index % 3 !== 0, isDominated: index % 3 === 1 })),
});

test('mosaics follow the theme and stay inside the limits of Telegram', async () => {
  const bands = [band('Básico', '#1E90FF', 14), band('Dourado', '#FFD700', 5), band('Gostosuras ou Travessuras', '#D77CE1', 9)];
  const data = await renderMosaic({ layout: 'categories', title: null, theme, backgroundUrl: url(3), bands });
  save('mosaic.png', data);
  const image = await pixels(data);
  assert.equal(image.width, 50 * 2 + 280 + 15 + 12 * 140 + 11 * 15 + 20);

  const sprite = await renderMosaic({ layout: 'sprite', title: 'Pato de nome enorme mesmo', theme, backgroundUrl: null, bands: bands.map((item) => ({ ...item, items: item.items.slice(1, 3) })) });
  save('sprite.png', sprite);
  assert.equal((await pixels(sprite)).width, 1100);

  const tall = await pixels(await renderMosaic({ layout: 'categories', title: null, theme: { ...theme, maxColumns: 1, finalScale: 2 }, backgroundUrl: null, bands: [band('Básico', '#1E90FF', 120)] }));
  assert.ok(tall.height <= 2560 && tall.height / tall.width < 20, `${tall.width}x${tall.height}`);
  await assert.rejects(renderMosaic({ layout: 'categories', title: null, theme, backgroundUrl: null, bands: [] }), /não tem elementais/);

  const mosaicTemplate = {
    width: 1200, height: 900,
    canvas: { version: '7.4.0', objects: [
      { type: 'Rect', left: 600, top: 450, originX: 'center', originY: 'center', width: 1200, height: 900, fill: '#0000ff', customType: 'background_layer' },
      { type: 'Textbox', left: 600, top: 70, originX: 'center', originY: 'center', width: 900, fontSize: 40, fill: '#ffffff', textAlign: 'center', fontFamily: 'Lilita One', text: 'TÍTULO', bindField: 'mosaic.title' },
      { type: 'Rect', left: 600, top: 520, originX: 'center', originY: 'center', width: 1000, height: 640, fill: 'rgba(0,0,0,0.1)', customType: 'mosaic_grid', bindField: 'mosaic.grid' },
      { type: 'Rect', left: 20, top: 880, originX: 'center', originY: 'center', width: 30, height: 30, fill: '#00ff00' },
    ] },
  };
  const fabricMosaic = await renderMosaic({
    layout: 'categories', title: null, theme, backgroundUrl: null, bands,
    fields: { 'mosaic.title': 'COLEÇÃO PERSONALIZADA', 'mosaic.subtitle': 'C7S1' },
  }, mosaicTemplate);
  save('mosaic-fabric.png', fabricMosaic);
  const fabricImage = await pixels(fabricMosaic);
  assert.deepEqual([fabricImage.width, fabricImage.height], [1200, 900]);
  near(fabricImage.at(5, 5), [0, 0, 255, 255]);
  near(fabricImage.at(20, 880), [0, 255, 0, 255]);
});

test('item art fills its own box: transparent margins do not count and every fit stays inside the box', async () => {
  // Um item de 100x100 no meio de uma imagem de 1000x1000 toda transparente em volta.
  const padded = canvasLibrary.createCanvas(1000, 1000);
  padded.getContext('2d').fillStyle = '#ff0000';
  padded.getContext('2d').fillRect(450, 450, 100, 100);
  files.set(url(4), padded.toBuffer('image/png'));
  const box = { type: 'Image', src: '', width: 200, height: 200, left: 100, top: 100, originX: 'left', originY: 'top', bindField: 'combo.pickaxe' };
  const draw = async (imageFit) => pixels(await renderCard(
    { width: 600, height: 600, canvas: { version: '7.4.0', background: '#000000', objects: [{ ...box, imageFit }] } },
    { fields: {}, images: { 'combo.pickaxe': url(4) } },
  ));

  for (const fit of [undefined, 'contain', 'cover', 'stretch']) {
    const image = await draw(fit);
    // O item ocupa a caixa inteira (100..300), em vez de 20 px no centro dela.
    near(image.at(105, 105), [255, 0, 0, 255]);
    near(image.at(295, 295), [255, 0, 0, 255]);
    // Nada sai da caixa: o ajuste não usa mais o card inteiro.
    near(image.at(50, 50), [0, 0, 0, 255]);
    near(image.at(400, 400), [0, 0, 0, 255]);
  }
  // Tamanho original: os 100 px visíveis, no centro da caixa.
  const original = await draw('original');
  near(original.at(200, 200), [255, 0, 0, 255]);
  near(original.at(120, 120), [0, 0, 0, 255]);
});

test('the shop grid fills its area with any number of lines and draws items without art', async () => {
  const item = (name, changes = {}) => ({ name, subtitle: 'Rodas', priceLabel: '300 Credits', priceText: '300', hasCoin: true, imageUrl: null, rarityColor: '#f08d3a', paintName: null, paintColor: null, badge: null, ...changes });
  const section = (title, count, extra = {}) => ({ title, subtitle: 'Até 29/12/2026 às 17h', upcoming: false, items: Array.from({ length: count }, (_, index) => item(title + index)), ...extra });
  const canvas = { version: '6.0.0', objects: [
    { type: 'Rect', left: 700, top: 900, originX: 'center', originY: 'center', width: 1400, height: 1800, fill: '#020A1C', strokeWidth: 0 },
    { type: 'Rect', left: 700, top: 1000, originX: 'center', originY: 'center', width: 1360, height: 1370, fill: '#ff0000', strokeWidth: 0, customType: 'mosaic_grid', bindField: 'mosaic.grid' }] };
  const theme = { maxColumns: 4, itemGap: 16, rowGap: 24, categoryGap: 24 };
  const draw = (shopSections) => renderMosaic({ layout: 'shop', theme, backgroundUrl: null, bands: [], shopSections, fields: {}, images: {} }, { width: 1400, height: 1800, canvas });
  for (const [name, sections] of Object.entries({
    linhas: [section('DESTAQUES', 11, { lines: [3, 4, 4], row: 0 })],
    juntas: [section('FERRARI', 1, { lines: [1], row: 0 }), section('AUDI', 1, { lines: [1], row: 0 }), section('OUTRA', 3, { lines: [3], row: 1 })],
    antiga: [section('SEM FILEIRAS', 9)],
    cheia: Array.from({ length: 9 }, (_, index) => section('S' + index, 4, { lines: [4], row: index })),
  })) {
    const data = await draw(sections);
    save('loja-' + name + '.png', data);
    const { width, height, at } = await pixels(data);
    assert.deepEqual([width, height], [1400, 1800]);
    const [red, green] = at(690, 1000);
    assert.ok(red < 120 && green < 120, name);
    assert.deepEqual(at(5, 1795).slice(0, 3), [2, 10, 28], name);
  }
});

test('the Fortnite shop uses its own cards, with the colors of the offer, and leaves out an empty section title', async () => {
  const item = (name, changes = {}) => ({ name, subtitle: 'Traje', priceLabel: '1.500 V-Bucks', priceText: '1.500', hasCoin: true, oldPrice: '2.000', imageUrl: null, rarityColor: null, paintName: null, paintColor: null, badge: 'Novo', colors: ['#00c800', '#00c800'], ...changes });
  const canvas = { version: '6.0.0', objects: [
    { type: 'Rect', left: 700, top: 500, originX: 'center', originY: 'center', width: 1400, height: 1000, fill: '#020A1C', strokeWidth: 0 },
    { type: 'Rect', left: 700, top: 500, originX: 'center', originY: 'center', width: 1360, height: 900, fill: '#ff0000', strokeWidth: 0, customType: 'mosaic_grid', bindField: 'mosaic.grid' }] };
  const theme = { maxColumns: 6, itemGap: 12, rowGap: 12, categoryGap: 20 };
  const draw = (title, count, changes) => renderMosaic({ layout: 'shop', style: 'fortnite', theme, backgroundUrl: null, bands: [], fields: {}, images: {},
    shopSections: [{ title, subtitle: null, upcoming: false, items: Array.from({ length: count }, (_, index) => item('Skin ' + index, changes)) }] }, { width: 1400, height: 1000, canvas });
  const titled = await pixels(await draw('MARVEL', 6));
  const untitled = await pixels(await draw('', 6, { isHit: true, badge: null, oldPrice: null, hasCoin: false }));
  const isGreen = ([red, green, blue]) => green > 150 && red < 190 && blue < 190;
  // O primeiro card começa no alto da área só quando a seção não tem nome.
  assert.ok(!isGreen(titled.at(200, 65)));
  assert.ok(isGreen(untitled.at(200, 65)));
  assert.ok(isGreen(titled.at(200, 125)));
  save('loja-fortnite.png', await draw('MARVEL', 17));
});

test('a skin stays centered by its body, whatever the shadow on the floor', async () => {
  const art = canvasLibrary.createCanvas(1000, 1000);
  const context = art.getContext('2d');
  context.fillStyle = '#ff0000';
  context.fillRect(300, 0, 200, 1000);
  context.fillStyle = 'rgba(0, 0, 0, 0.3)';
  context.fillRect(500, 900, 300, 100);
  files.set(url(5), art.toBuffer('image/png'));
  const box = { type: 'Image', src: '', width: 400, height: 500, left: 300, top: 300, originX: 'center', originY: 'center', bindField: 'skin' };
  for (const [imageFit, half] of [['livre', 50], ['contain', 50]]) {
    const image = await pixels(await renderCard({ width: 600, height: 600, canvas: { version: '7.4.0', background: '#ffffff', objects: [{ ...box, imageFit }] } }, { fields: {}, images: { skin: url(5) } }));
    let [left, right] = [600, 0];
    for (let x = 0; x < 600; x++) { const [red, green] = image.at(x, 300); if (red > 200 && green < 60) { left = Math.min(left, x); right = Math.max(right, x); } }
    assert.ok(Math.abs((left + right) / 2 - 300) <= 2, `${imageFit}: ${left}-${right}`);
    assert.ok(Math.abs((right - left) / 2 - half) <= 2, `${imageFit}: ${left}-${right}`);
  }
});

test('the background follows the content when the template asks for it, with the chosen border', async () => {
  const nodes = (mosaicTheme, extra = []) => ({ width: 1200, height: 1600, canvas: { version: '7.4.0', objects: [
    { type: 'Rect', left: 600, top: 800, originX: 'center', originY: 'center', width: 1200, height: 1600, fill: '#0000ff', strokeWidth: 0 },
    { type: 'Rect', left: 50, top: 200, originX: 'left', originY: 'top', width: 1100, height: 1300, fill: '#ff0000', customType: 'mosaic_grid', bindField: 'mosaic.grid', mosaicTheme }, ...extra] } });
  let drawn = 0;
  const draw = async (template, bands, layout = 'categories', extra = {}) => {
    const data = await renderMosaic({ layout, title: null, theme, backgroundUrl: null, bands, ...extra }, template);
    save(`fit-${drawn++}.png`, data);
    return pixels(data);
  };
  const few = [band('Básico', '#1E90FF', 4)];
  const isBlue = ([red, green, blue]) => red < 8 && green < 8 && blue > 247;
  // Sem nada além do fundo, a imagem é o conteúdo mais a borda dos quatro lados.
  for (const border of [0, 30, 100]) {
    const image = await draw(nodes({ fitBackground: true, autoColumns: true, border }), few);
    assert.ok(image.height < 700, `${image.width}x${image.height}`);
    if (!border) continue;
    for (const [x, y] of [[border - 3, image.height / 2], [image.width - border + 2, image.height / 2], [image.width / 2, border - 3], [image.width / 2, image.height - border + 2]]) assert.ok(isBlue(image.at(x, y)), `borda ${border} em ${x},${y}`);
    for (const [x, y] of [[border + 4, border + 4], [image.width / 2, border + 4]]) assert.ok(!isBlue(image.at(x, y)), `conteúdo ${border}`);
  }
  // O título fica no alto, o rodapé acompanha a grade e a moldura encolhe junto.
  const [header, footer] = [{ type: 'Rect', left: 0, top: 0, width: 1200, height: 120, originX: 'left', originY: 'top', fill: '#00ff00', strokeWidth: 0 }, { type: 'Rect', left: 0, top: 1540, width: 1200, height: 40, originX: 'left', originY: 'top', fill: '#ffff00', strokeWidth: 0 }];
  const framed = await draw(nodes({ fitBackground: true, autoColumns: true, border: 30 }, [header, footer]), few);
  assert.equal(framed.width, 1200);
  near(framed.at(600, 60), [0, 255, 0, 255]);
  near(framed.at(600, framed.height - 50), [255, 255, 0, 255]);
  assert.ok(isBlue(framed.at(600, framed.height - 10)));
  // Muitas cartas com colunas fixas: a imagem cresce, dentro do que o Telegram aceita.
  const long = await draw(nodes({ fitBackground: true, maxColumns: 4, border: 20 }), [band('A', '#1E90FF', 60), band('B', '#FFD700', 60)]);
  assert.ok(long.height > long.width && long.height <= 2560, `${long.width}x${long.height}`);
  assert.ok((await draw(nodes({ fitBackground: true }), few, 'sprite')).height <= 1600);
  const shopSections = [{ title: 'HOJE', subtitle: null, upcoming: false, items: Array.from({ length: 3 }, (_, index) => ({ name: 'Item ' + index, subtitle: null, priceLabel: '300', imageUrl: null, rarityColor: null, paintName: null, paintColor: null, badge: null })) }];
  const shop = await draw(nodes({ fitBackground: true, border: 20 }), [], 'shop', { shopSections });
  assert.ok(shop.width === 1200 && shop.height < 1000, `${shop.width}x${shop.height}`);
});

test('the watermark is drawn over everything, only when it is on', async () => {
  const mark = { isEnabled: true, kind: 'text', text: '████', src: '', position: 'mc', size: 60, opacity: 1, angle: 0, color: '#00ff00', hasShadow: false };
  const card = (watermark) => ({ width: 100, height: 100, canvas: { objects: [{ type: 'Rect', left: 50, top: 50, originX: 'center', originY: 'center', width: 100, height: 100, fill: '#ff0000', strokeWidth: 0 }], watermark } });
  const payload = { fields: {}, images: {} };
  const plain = await renderCard(card(undefined), payload);
  assert.deepEqual(await renderCard(card({ ...mark, isEnabled: false }), payload), plain);
  assert.notDeepEqual(await renderCard(card(mark), payload), plain);
  const picture = await pixels(await renderCard(card({ ...mark, kind: 'image', src: `asset://${id(2)}`, position: 'br', size: 40 }), payload));
  assert.deepEqual(picture.at(5, 5), (await pixels(plain)).at(5, 5));
  assert.notDeepEqual(picture.at(80, 80), (await pixels(plain)).at(80, 80));
});
