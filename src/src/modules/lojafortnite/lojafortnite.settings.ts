import { pool } from '../../infra/database/postgres.config';
import { HttpError } from '../../shared/http';
import { TargetSettings } from '../bots/shop-targets';
import { OfferType, OFFER_TYPES } from './shop.offers';

export const LOJAFORTNITE_BOT_ID = 'lojafortnite';
const CATEGORY = 'Loja Fortnite';

/** `message`: nova mensagem, logo depois da imagem. `comment`: comentário na postagem do canal, no grupo de discussão dele. */
export type FileMode = 'off' | 'message' | 'comment';
export interface LojafortniteSettings extends TargetSettings {
  postAllPages: boolean;
  /** Publicar também o que entra no meio do dia. */
  postChanges: boolean;
  fileMode: FileMode;
  /** Tipos que não entram na imagem. */
  hiddenTypes: OfferType[];
  /** Legenda da postagem; nula usa a padrão. */
  caption: string | null;
  postPrediction: boolean;
  postPredictionResult: boolean;
  /** Hora de Brasília em que a previsão da próxima loja é feita. */
  predictionHour: number;
  predictionSize: number;
}

export function readSettings(raw: Record<string, unknown> | null | undefined): LojafortniteSettings {
  const { predictionHour, predictionSize, fileMode, hiddenTypes } = raw ?? {};
  return {
    autoPostChannel: raw?.autoPostChannel !== false, autoPostGroups: raw?.autoPostGroups !== false, postAllPages: raw?.postAllPages !== false, postChanges: raw?.postChanges !== false,
    targets: (raw?.postTargets as Record<string, boolean> | undefined) ?? {},
    fileMode: fileMode === 'message' || fileMode === 'comment' ? fileMode : 'off',
    hiddenTypes: Array.isArray(hiddenTypes) ? hiddenTypes.filter((type): type is OfferType => type in OFFER_TYPES) : ['track'],
    caption: typeof raw?.postCaption === 'string' && raw.postCaption.trim() ? raw.postCaption : null,
    postPrediction: raw?.postPrediction === true, postPredictionResult: raw?.postPredictionResult === true,
    predictionHour: Number.isInteger(predictionHour) ? Math.min(20, Math.max(12, predictionHour as number)) : 17,
    predictionSize: Number.isInteger(predictionSize) ? Math.min(20, Math.max(5, predictionSize as number)) : 10,
  };
}

export async function botSettings(botId: string): Promise<{ status: string; settings: LojafortniteSettings }> {
  const { rows } = await pool.query<{ status: string; config_data: Record<string, unknown> }>(
    'SELECT status, config_data FROM bot_engine.tb_bot WHERE id_bot = $1 AND category = $2', [botId, CATEGORY]);
  if (!rows[0]) throw new HttpError(404, 'Bot da Loja Fortnite não encontrado.');
  return { status: rows[0].status, settings: readSettings(rows[0].config_data) };
}

export async function saveSettings(botId: string, { targets: postTargets, caption: postCaption, ...flags }: LojafortniteSettings): Promise<void> {
  await pool.query('UPDATE bot_engine.tb_bot SET config_data = config_data || $2::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id_bot = $1',
    [botId, JSON.stringify({ ...flags, postTargets, postCaption })]);
}
