import crypto from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { uploadsDirectory } from '../../shared/storage/image-store';
import { drawImage } from '../render/render-queue';
import { PublishedTemplate, publishedTemplates, siteTemplate } from '../render/site-templates';
import { Card, CARD_COLUMNS, CARD_FROM, cardPayload } from './fortcards.cards';
import { FORTCARDS_BOT, readSettings } from './fortcards.config';

/** Aumente ao mudar o desenho do image-worker, para refazer as imagens do site. */
const REVISION = 1;
const POLL_MS = 60_000;
/** Um card que o image-worker recusou só é tentado de novo depois disto, para não travar a fila. */
const RETRY_MS = 60 * 60_000;
const FOLDER = 'cards';

type Row = Card & { imageKey: string | null };
interface Task { card: Row; template: PublishedTemplate | null; key: string | null; payload: ReturnType<typeof cardPayload> | null }

const failures = new Map<string, number>();
const hasFailed = (key: string | null) => key !== null && Date.now() - (failures.get(key) ?? 0) < RETRY_MS;

/**
 * Cards do site desenhados com um modelo do Fabric: o próprio do card ou, sem ele, o escolhido em Ferramentas > Sites. Sem nenhum dos dois,
 * quem desenha é o site. A chave guarda do que a imagem foi feita, então uma versão nova do modelo ou uma arte trocada a refaz sozinha.
 */
class FortcardsSiteImages {
  /** Cards visíveis no site cuja imagem não corresponde ao modelo de agora. */
  private async tasks(): Promise<Task[]> {
    const [general, { signature }, cards] = await Promise.all([
      siteTemplate('fortcards_card'), readSettings(),
      // Primeiro o que mais aparece: a loja de hoje, os cards que alguém já tem e, por fim, os outros.
      pool.query<Row>(
        `SELECT ${CARD_COLUMNS}, k.site_image_key AS "imageKey" ${CARD_FROM}
         LEFT JOIN gamification.tb_fortcards_shop shop ON shop.fk_id_cosmetic = k.fk_id_cosmetic
         LEFT JOIN (SELECT fk_id_card, COUNT(*) AS owners FROM gamification.tb_fortcards_album GROUP BY 1) album ON album.fk_id_card = k.id_card
         WHERE k.status = 'available' OR album.owners > 0 OR k.site_image_url IS NOT NULL
         ORDER BY shop.fk_id_cosmetic IS NULL, album.owners DESC NULLS LAST, k.id_card`)]);
    const own = await publishedTemplates(FORTCARDS_BOT, [...new Set(cards.rows.flatMap((card) => card.templateCode ?? []))]);
    return cards.rows.flatMap((card): Task[] => {
      const template = (card.templateCode && own.get(card.templateCode)) || general;
      if (!template) return card.siteImageUrl ? [{ card, template: null, key: null, payload: null }] : [];
      const payload = cardPayload(card, signature);
      const key = crypto.createHash('sha1').update(JSON.stringify([REVISION, template.id, payload])).digest('hex');
      return key === card.imageKey ? [] : [{ card, template, key, payload }];
    });
  }

  async outdated(): Promise<number> {
    return (await this.tasks()).length;
  }

  /** Um card por vez: entre um e outro, o image-worker atende os pedidos dos bots. */
  async drawPending(): Promise<number> {
    let drawn = 0;
    const tasks = await this.tasks();
    // Voltar ao desenho do site não depende do image-worker, então não espera a fila.
    for (const { card } of tasks.filter((task) => !task.template)) await this.replace(card, null, null);
    for (const { card, template, key, payload } of tasks) {
      if (!template || !key || !payload || hasFailed(key)) continue;
      if (again) break;
      try {
        const { image } = await drawImage({
          kind: 'card', width: template.width, height: template.height, canvas: JSON.stringify(template.canvas), payload, output: 'jpeg' });
        const name = `${card.id}-${key.slice(0, 12)}.jpg`;
        await fs.mkdir(path.join(uploadsDirectory(), FOLDER), { recursive: true });
        await fs.writeFile(path.join(uploadsDirectory(), FOLDER, name), image);
        await this.replace(card, `/uploads/${FOLDER}/${name}`, key);
        drawn += 1;
      } catch (error) {
        // Só a recusa do desenho é do card. Com o image-worker desligado, a volta inteira fica para depois.
        if (!(error instanceof HttpError && error.statusCode === 409)) throw error;
        failures.set(key, Date.now());
        console.warn(`[FortCards] O card ${card.id} não foi desenhado para o site:`, error.message);
      }
    }
    return drawn;
  }

  private async replace(card: Row, url: string | null, key: string | null): Promise<void> {
    await pool.query('UPDATE gamification.tb_fortcards_card SET site_image_url = $2, site_image_key = $3 WHERE id_card = $1', [card.id, url, key]);
    const previous = card.siteImageUrl;
    if (previous && previous !== url) await fs.rm(path.join(uploadsDirectory(), FOLDER, path.basename(previous)), { force: true });
  }

  /** Começa logo depois de uma mudança, sem esperar a próxima verificação. */
  wake(): void {
    if (timer) void tick();
  }
}

export const fortcardsSiteImages = new FortcardsSiteImages();

let timer: NodeJS.Timeout | null = null;
let isDrawing = false;
/** Algo mudou durante o desenho: a lista em andamento é abandonada e refeita. */
let again = false;

async function tick(isWake = true): Promise<void> {
  if (isDrawing) { again ||= isWake; return; }
  isDrawing = true;
  try {
    do {
      again = false;
      const drawn = await fortcardsSiteImages.drawPending();
      if (drawn) console.log(`[FortCards] ${drawn} card(s) do site desenhado(s).`);
    } while (again);
  } catch (error) {
    console.warn('[FortCards] Cards do site esperando o desenho:', error instanceof Error ? error.message : error);
  } finally {
    isDrawing = false;
  }
}

export function startFortcardsSiteImages(): void {
  if (timer) return;
  timer = setInterval(() => void tick(false), POLL_MS);
  timer.unref();
  void tick();
}

export function stopFortcardsSiteImages(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
