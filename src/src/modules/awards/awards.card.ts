import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { storeImage, StoredImage } from '../../shared/storage/image-store';
import { AWARDS_LOGO } from '../render/awards-card.template';
import { drawImage } from '../render/render-queue';

/** O modelo editado no Fabric (`/ferramentas/fabric`): a versão publicada é a que vale. */
const TEMPLATE_CODE = 'awards_skin';

export interface AwardsCard extends StoredImage {
  origin: 'fabric';
  templateName: string;
  cosmeticId: number;
  cosmeticName: string;
}

/**
 * Desenha o card do FNBR Awards de um cosmético da base de conhecimento e guarda o resultado na biblioteca de imagens,
 * marcado como montado pelo Fabric com a versão do modelo e o cosmético usados.
 * A arte e o nome vêm do catálogo local, nunca de quem pede. O mesmo cosmético com o mesmo modelo dá o mesmo arquivo.
 */
export async function awardsCosmeticCard(cosmeticId: number, userId: string): Promise<AwardsCard> {
  return drawAwardsCard(cosmeticId, userId);
}

/** O mesmo desenho, também para a rodada automática das skins do ano (`userId` nulo: ninguém enviou). */
export async function drawAwardsCard(cosmeticId: number, userId: string | null): Promise<AwardsCard> {
  const cosmetic = (await pool.query(
    `SELECT name, COALESCE(featured_url, icon_url, small_icon_url) AS url FROM cosmetics.tb_cosmetic WHERE id_cosmetic = $1`, [cosmeticId])).rows[0];
  if (!cosmetic) throw new HttpError(404, 'Cosmético não encontrado.');
  if (!cosmetic.url) throw new HttpError(409, 'Este cosmético não tem arte no catálogo.');
  const template = (await pool.query(
    `SELECT t.name, v.id_version AS "versionId", v.width, v.height, v.canvas_json AS canvas
     FROM bot_engine.tb_render_template t JOIN bot_engine.tb_render_template_version v ON v.id_version = t.fk_id_published_version
     WHERE t.fk_id_bot = 'fortme' AND t.code = $1`, [TEMPLATE_CODE])).rows[0];
  if (!template) throw new HttpError(409, 'O modelo do card do FNBR Awards ainda não foi publicado.');
  const { image } = await drawImage({
    kind: 'card', width: template.width, height: template.height, canvas: JSON.stringify(template.canvas), output: 'jpeg',
    payload: { fields: { 'awards.name': String(cosmetic.name).toLocaleUpperCase('pt-BR') }, images: { 'awards.skin': cosmetic.url, 'awards.logo': AWARDS_LOGO } },
  });
  const stored = await storeImage(image, `${cosmetic.name} - FNBR Awards.jpg`, userId,
    { origin: 'fabric', templateVersionId: template.versionId, cosmeticId });
  return { ...stored, origin: 'fabric', templateName: template.name, cosmeticId, cosmeticName: cosmetic.name };
}
