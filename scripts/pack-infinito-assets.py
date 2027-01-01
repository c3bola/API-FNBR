"""Recorta as folhas de `game/assets` (geradas por IA) nos arquivos que o jogo usa, em `src/public/games/infinito`.

Uso: python scripts/pack-infinito-assets.py <pasta game/assets> [pasta de saida]
Requer opencv-python, numpy e pillow. Cada arquivo de saida e uma vaga que o painel pode trocar: os tamanhos estao em `games.assets.ts`.
"""
import math
import shutil
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageOps

SOURCE = Path(sys.argv[1])
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parents[1] / 'src/public/games/infinito'
PLAYER_CELL = (200, 250)
ELEMENTAL_CELL = (112, 144)
# Linha em que se pisa, contada do topo de cada plataforma.
SURFACE = 44
PLATFORM_HEIGHT = 156


def load(name):
    """RGBA com a borda firme: a IA deixou um halo quase transparente em volta de cada desenho."""
    image = cv2.cvtColor(cv2.imread(str(SOURCE / name), cv2.IMREAD_UNCHANGED), cv2.COLOR_BGRA2RGBA)
    alpha = image[..., 3].astype(np.float32)
    image[..., 3] = np.clip((alpha - 60) * 255 / 160, 0, 255).astype(np.uint8)
    return image


def pieces(image, smallest):
    """Cada desenho solto da folha: (caixa, recorte so com ele, area)."""
    _, labels, stats, _ = cv2.connectedComponentsWithStats((image[..., 3] > 70).astype(np.uint8), connectivity=8)
    grown = cv2.dilate(labels.astype(np.float32), np.ones((3, 3))).astype(np.int32)
    found = []
    for index in range(1, len(stats)):
        x, y, w, h, area = stats[index]
        if area < smallest:
            continue
        crop = image[y:y + h, x:x + w].copy()
        mine = (labels[y:y + h, x:x + w] == index) | ((labels[y:y + h, x:x + w] == 0) & (grown[y:y + h, x:x + w] == index))
        crop[~mine] = 0
        found.append(((int(x), int(y), int(w), int(h)), crop, int(area)))
    return found


def save(image, name, lossless=False):
    path = OUT / f'{name}.webp'
    path.parent.mkdir(parents=True, exist_ok=True)
    # Sem cor escondida sob o transparente: ela so aumenta o arquivo.
    image[image[..., 3] == 0] = 0
    Image.fromarray(image).save(path, 'WEBP', quality=88, method=6, lossless=lossless, exact=False)


def paste(canvas, crop, left, top):
    h, w = crop.shape[:2]
    y0, x0 = max(0, top), max(0, left)
    y1, x1 = min(canvas.shape[0], top + h), min(canvas.shape[1], left + w)
    if (y1 - y0, x1 - x0) != (h, w):
        print('  cortado:', left, top, w, h, 'em', canvas.shape[:2])
    source = crop[y0 - top:y1 - top, x0 - left:x1 - left]
    mask = source[..., 3] > 0
    canvas[y0:y1, x0:x1][mask] = source[mask]


def centre(crop):
    """Meio do corpo, e nao da caixa: um braco esticado nao empurra o personagem."""
    weights = (crop[..., 3] > 70).sum(axis=0)
    return int(round((np.arange(len(weights)) * weights).sum() / weights.sum()))


def sheet(image, columns, rows, cell, smallest, aligned_rows=(), picks=None, body=None):
    """Remonta a folha numa grade, com os pes na mesma linha. Nas `aligned_rows` cada quadro pisa na linha; nas outras vale a altura do desenho.
    Com `body`, a folha toda muda de tamanho para o corpo da primeira linha ter essa altura."""
    height, width = image.shape[:2]
    grid = {}
    for box, crop, area in pieces(image, smallest):
        column = min(columns - 1, int((box[0] + box[2] / 2) // (width / columns)))
        row = min(rows - 1, int((box[1] + box[3] / 2) // (height / rows)))
        if (column, row) not in grid or grid[column, row][2] < area:
            grid[column, row] = (box, crop, area)
    assert len(grid) == columns * rows, f'faltam quadros: {len(grid)} de {columns * rows}'
    if body:
        scale = min(body / float(np.median([grid[column, 0][0][3] for column in range(columns)])), *((cell[0] - 4) / box[2] for box, _, _ in grid.values()), *((cell[1] - 8) / box[3] for box, _, _ in grid.values()))
        for key, (box, crop, area) in grid.items():
            size = (round(box[2] * scale), round(box[3] * scale))
            top = round((box[1] + box[3]) * scale) - size[1]
            grid[key] = ((box[0], top, *size), cv2.resize(crop, size, interpolation=cv2.INTER_CUBIC), area)
    canvas = np.zeros((cell[1] * rows, cell[0] * columns, 4), np.uint8)
    for row in range(rows):
        base = max(grid[column, row][0][1] + grid[column, row][0][3] for column in range(columns))
        for column in range(columns):
            box, crop, _ = grid[(picks or {}).get(row, range(columns))[column], row]
            lift = 0 if row in aligned_rows else base - (box[1] + box[3])
            left = min(max(0, cell[0] // 2 - centre(crop)), cell[0] - crop.shape[1])
            cell_image = np.zeros((cell[1], cell[0], 4), np.uint8)
            paste(cell_image, crop, left, cell[1] - 4 - lift - crop.shape[0])
            canvas[row * cell[1]:(row + 1) * cell[1], column * cell[0]:(column + 1) * cell[0]] = cell_image
    return canvas


def surface_of(crop):
    """Primeira linha quase toda preenchida: onde os pes encostam."""
    filled = (crop[..., 3] > 70).sum(axis=1)
    return int(np.argmax(filled > crop.shape[1] * 0.86))


def platform(crop, is_clean):
    surface = surface_of(crop)
    if is_clean:
        # Cactos, pedras e cristais desenhados na propria plataforma parecem obstaculos e nao sao.
        crop[:max(0, surface - 2)] = 0
    canvas = np.zeros((PLATFORM_HEIGHT, crop.shape[1], 4), np.uint8)
    paste(canvas, crop, 0, SURFACE - surface - 2)
    return canvas


def players():
    for file in sorted((SOURCE / 'players').glob('*.png')):
        print(file.stem)
        save(sheet(load(f'players/{file.name}'), 6, 3, PLAYER_CELL, 2500, aligned_rows=(1,)), f'players/{file.stem}')


def moves():
    """Movimentos extras: a IA entrega a folha larga (16:9), e sem remontar o personagem sai amassado."""
    for file in sorted((SOURCE / 'moves').glob('*.png')):
        print('movimentos:', file.stem)
        save(sheet(load(f'moves/{file.name}'), 6, 5, PLAYER_CELL, 2500, body=200), f'moves/{file.stem}')


ELEMENTALS = ['seta', 'galaxia', 'pimentao', 'doutor', 'banana', 'rocha']


def ready():
    """Folhas que já vieram na medida, com o fundo transparente: só mudam de formato."""
    for source, name in (('Embananado-Sol-V6', 'players/embananado-sol'), ('Embananado-Sol-V6-Extras', 'moves/embananado-sol')):
        Image.open(SOURCE / f'{source}.png').convert('RGBA').save(OUT / f'{name}.webp', 'WEBP', quality=88, method=6)


def elementals():
    # O fogo do pimentao so foi desenhado em tres dos seis quadros: os outros fariam a chama piscar.
    whole = sheet(load('elementais/elementais.png'), 6, 6, ELEMENTAL_CELL, 2000, picks={2: [0, 0, 2, 2, 5, 5]})
    for row, name in enumerate(ELEMENTALS):
        save(whole[row * ELEMENTAL_CELL[1]:(row + 1) * ELEMENTAL_CELL[1]].copy(), f'elementals/{name}')


BIOMES = ['floresta', 'deserto', 'gelo', 'vazio', 'tecnologia']
# Meio de cada peca na folha: coluna (x) por bioma.
PROPS = {
    ('floresta', 'hazard-low'): 1115, ('floresta', 'hazard-tall'): 920, ('floresta', 'decor-1'): 1200, ('floresta', 'decor-2'): 1280,
    ('deserto', 'hazard-low'): 1098, ('deserto', 'hazard-tall'): 841, ('deserto', 'decor-1'): 1192, ('deserto', 'decor-2'): 932,
    ('gelo', 'hazard-low'): 842, ('gelo', 'hazard-tall'): 1196, ('gelo', 'decor-1'): 936, ('gelo', 'decor-2'): 1025,
    ('vazio', 'hazard-low'): 1112, ('vazio', 'hazard-tall'): 1025, ('vazio', 'decor-1'): 938, ('vazio', 'decor-2'): 1203,
    ('tecnologia', 'hazard-low'): 843, ('tecnologia', 'hazard-tall'): 1186, ('tecnologia', 'decor-1'): 943, ('tecnologia', 'decor-2'): 1278,
}


def scenery():
    image = load('cenario/platforms.png')
    found = pieces(image, 900)
    band = image.shape[0] / len(BIOMES)
    for index, biome in enumerate(BIOMES):
        row = [item for item in found if index * band <= item[0][1] + item[0][3] - 8 < (index + 1) * band]
        for size, middle in (('s', 84), ('l', 286), ('m', 505)):
            crop = next(crop for box, crop, _ in row if box[0] <= middle <= box[0] + box[2])
            save(platform(crop.copy(), biome in ('deserto', 'gelo', 'vazio')), f'scenes/{biome}/platform-{size}')
        for (name, slot), middle in PROPS.items():
            if name != biome:
                continue
            # No gelo ha estalactites em cima dos espinhos: vale a peca de baixo.
            box, crop, _ = max((item for item in row if item[0][0] <= middle <= item[0][0] + item[0][2]), key=lambda item: item[0][1] + item[0][3])
            save(crop.copy(), f'scenes/{biome}/{slot}')


def strip(name, frames, target):
    """Tira de uma peca animada: cada quadro centralizado pelos pes, que estao na mesma linha em todos."""
    image = load(name)
    alpha = image[..., 3] > 70
    cell = image.shape[1] / frames
    rows = np.where(alpha.sum(axis=1) > 2)[0]
    top, bottom = int(rows.min()), int(rows.max()) + 1
    crops = []
    for index in range(frames):
        left, right = round(index * cell), round((index + 1) * cell)
        feet = np.where(alpha[bottom - (bottom - top) // 10:bottom, left:right].any(axis=0))[0]
        columns = np.where(alpha[top:bottom, left:right].any(axis=0))[0]
        middle = (feet.min() + feet.max()) // 2
        crops.append((left + middle, max(middle - columns.min(), columns.max() - middle) + 2))
    half = max(reach for _, reach in crops)
    canvas = np.zeros((bottom - top + 2, half * 2 * frames, 4), np.uint8)
    for index, (middle, reach) in enumerate(crops):
        left = max(0, middle - reach)
        piece = image[top:bottom, left:min(image.shape[1], middle + reach)].copy()
        paste(canvas, piece, index * half * 2 + half - (middle - left), 2)
    save(canvas, target)


def icon(image, box, name, size):
    """Icone da folha de interface, que e JPEG sobre fundo escuro: o fundo sai de fora para dentro."""
    x, y, w, h = box
    crop = image[y:y + h, x:x + w].copy()
    mask = np.zeros((h + 2, w + 2), np.uint8)
    work = cv2.cvtColor(crop, cv2.COLOR_RGB2BGR)
    for seed in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1), (w // 2, 0), (w // 2, h - 1), (0, h // 2), (w - 1, h // 2)]:
        if not mask[seed[1] + 1, seed[0] + 1]:
            cv2.floodFill(work, mask, seed, 0, (14,) * 3, (14,) * 3, 8 | cv2.FLOODFILL_MASK_ONLY | cv2.FLOODFILL_FIXED_RANGE | (255 << 8))
    alpha = cv2.GaussianBlur(cv2.erode(255 - mask[1:-1, 1:-1], np.ones((2, 2))), (3, 3), 0)
    scale = size / max(w, h)
    rgba = cv2.resize(np.dstack([crop, alpha]), None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    save(rgba, f'ui/{name}')


def medal(ui, box, name, tint=None):
    icon(ui, box, name, 128)
    if tint is None:
        return
    # A terceira medalha da folha e cinza-escura, igual a uma apagada: aqui ela ganha a cor de bronze.
    image = np.array(Image.open(OUT / 'ui' / f'{name}.webp').convert('RGBA'))
    light = np.clip((image[..., :3].max(axis=2).astype(np.float32) - 24) / 110, 0, 1)[..., None]
    dark, mid, bright = (np.array(colour, np.float32) for colour in tint)
    image[..., :3] = np.where(light < .5, dark + (mid - dark) * light * 2, mid + (bright - mid) * (light * 2 - 1)).astype(np.uint8)
    save(image, f'ui/{name}')


# Recortes da folha de interface: caixa (x, y, largura, altura) de cada um.
KIT = {
    'button-green': (28, 278, 135, 45), 'button-blue': (177, 278, 135, 45), 'button-gold': (327, 278, 134, 45), 'button-purple': (327, 335, 134, 45),
    'panel': (28, 27, 126, 223), 'card-gold': (312, 536, 82, 108), 'card-blue': (122, 536, 82, 108), 'ribbon': (28, 676, 188, 50), 'ribbon-gold': (1158, 410, 158, 38),
    'icon-back': (484, 280, 42, 44), 'icon-next': (539, 280, 42, 44), 'icon-play': (682, 280, 42, 44), 'icon-pause': (737, 280, 42, 44), 'icon-trophy': (792, 280, 42, 44),
    'icon-podium': (848, 280, 42, 44), 'icon-close': (959, 280, 42, 44), 'icon-home': (626, 336, 42, 46), 'icon-shop': (737, 336, 42, 46), 'icon-sound': (848, 336, 42, 46),
    'points': (1000, 563, 62, 58),
}


def kit(ui):
    """Molduras, botoes e icones. O fundo so entra pelos cantos: as molduras tem o miolo quase da mesma cor."""
    for name, (x, y, w, h) in KIT.items():
        x, y, w, h = x - 3, y - 3, w + 6, h + 6
        crop = ui[y:y + h, x:x + w].copy()
        mask = np.zeros((h + 2, w + 2), np.uint8)
        for seed in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
            if not mask[seed[1] + 1, seed[0] + 1]:
                cv2.floodFill(crop.copy(), mask, seed, 0, (16,) * 3, (16,) * 3, 8 | cv2.FLOODFILL_MASK_ONLY | cv2.FLOODFILL_FIXED_RANGE | (255 << 8))
        solid = cv2.erode(255 - mask[1:-1, 1:-1], np.ones((2, 2)))
        # O JPEG deixa ciscos em volta: ficam so as partes grandes.
        _, labels, stats, _ = cv2.connectedComponentsWithStats(solid, connectivity=4)
        alpha = np.isin(labels, [index for index in range(1, len(stats)) if stats[index][4] > 60]).astype(np.uint8) * 255
        alpha = cv2.morphologyEx(alpha, cv2.MORPH_OPEN, np.ones((5, 5)))
        _, labels, stats, _ = cv2.connectedComponentsWithStats(alpha, connectivity=4)
        largest = max(stats[1:, 4])
        alpha = np.isin(labels, [index for index in range(1, len(stats)) if stats[index][4] > largest * 0.1]).astype(np.uint8) * 255
        ys, xs = np.where(alpha > 0)
        rgba = np.dstack([crop, alpha])[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        save(cv2.resize(rgba, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC), f'ui/{name}')


def coin():
    """A moeda da corrida e feita aqui: a da folha tem 30 pixels e fundo de JPEG."""
    size, big = 72, 288
    image = Image.new('RGBA', (big, big))
    draw = ImageDraw.Draw(image)
    for inset, colour in ((8, '#7a3d05'), (22, '#ffd94a'), (50, '#d98a12'), (64, '#ffc52b')):
        draw.ellipse((inset, inset, big - inset, big - inset), fill=colour)
    centre_at, points = big / 2, []
    for step in range(10):
        radius, angle = (62 if step % 2 == 0 else 27), math.radians(step * 36 - 90)
        points.append((centre_at + radius * math.cos(angle), centre_at + 4 + radius * math.sin(angle)))
    draw.polygon(points, fill='#fff3b0', outline='#b36a08')
    draw.arc((30, 30, big - 30, big - 30), 190, 290, fill='#fff8d6', width=12)
    save(np.array(image.resize((size, size), Image.LANCZOS)), 'ui/coin')


def screens():
    ui = cv2.cvtColor(cv2.imread(str(SOURCE / 'ui/ui.jpeg')), cv2.COLOR_BGR2RGB)
    icon(ui, (576, 554, 76, 72), 'coupon', 128)
    icon(ui, (410, 554, 78, 74), 'star', 128)
    icon(ui, (662, 558, 66, 68), 'vbuck', 128)
    medal(ui, (1161, 453, 46, 58), 'medal-1')
    medal(ui, (1214, 453, 46, 58), 'medal-2')
    medal(ui, (1267, 453, 46, 58), 'medal-3', ((58, 26, 14), (176, 98, 48), (244, 176, 112)))
    kit(ui)
    # Na folha, as duas setas tem cores diferentes: a de voltar e a de avancar espelhada.
    save(np.array(Image.open(OUT / 'ui/icon-next.webp').convert('RGBA'))[:, ::-1].copy(), 'ui/icon-back')
    cover = Image.open(SOURCE / 'screens/thumb.jpeg').convert('RGB')
    cover.save(OUT / 'capa.jpg', quality=88, optimize=True)
    # O BotFather só aceita 640 x 360.
    ImageOps.fit(cover, (640, 360), Image.LANCZOS).save(OUT / 'capa-telegram.jpg', quality=90, optimize=True)


def sounds():
    names = {'dead': 'fim', 'elemental_coletado': 'elemental', 'menu': 'menu', 'power-up': 'poder'}
    (OUT / 'audio').mkdir(parents=True, exist_ok=True)
    for source, target in names.items():
        shutil.copyfile(SOURCE / 'audio' / f'{source}.m4a', OUT / 'audio' / f'{target}.m4a')


OUT.mkdir(parents=True, exist_ok=True)
players()
moves()
ready()
elementals()
scenery()
strip('cenario/jump_pad.png', 6, 'pieces/spring')
coin()
screens()
sounds()
print('pronto em', OUT)
