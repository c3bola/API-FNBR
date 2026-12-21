import { pool } from '../../infra/database/postgres.config';
import { Queryable } from '../../infra/database/transaction';

/** Condição de punição em vigor; o vencimento vale mesmo antes da rotina que muda o status. */
export const inForce = (alias: string) => `${alias}.status = 'active' AND (${alias}.expires_at IS NULL OR ${alias}.expires_at > NOW())`;

/**
 * Banido ou silenciado: enquanto a punição vigora, o assinante perde todos os benefícios do Clubinho. É calculado, para que o fim da
 * punição devolva o que a assinatura já dava. O silêncio de quem ainda não aceitou as regras não é punição.
 */
export const clubSuspended = (userColumn: string) => `EXISTS (
  SELECT 1 FROM community.tb_moderation_action sa WHERE sa.fk_id_user = ${userColumn} AND sa.type IN ('ban', 'mute') AND sa.source <> 'rules' AND ${inForce('sa')})`;

export interface TargetChat { platform_id: string; name: string }

/**
 * Onde vale uma punição sem grupo: todo grupo moderado em que o bot está. O do Clubinho entra no banimento, mesmo sem moderação ligada
 * nele, e fica fora do silenciamento.
 */
export async function globalChats(botId: string, type: 'ban' | 'mute', db: Queryable = pool): Promise<TargetChat[]> {
  return (await db.query(
    `SELECT c.platform_id, c.name FROM community.tb_comunidade c
     JOIN bot_engine.tb_comunidade_bot_setting s ON s.fk_id_comunidade = c.id_comunidade AND s.fk_id_bot = $1 AND s.presence <> 'absent'
     WHERE c.status = 'active' AND c.platform = 'telegram' AND c.type <> 'channel' AND ${globalScope('c', '$2')}
     ORDER BY c.name`, [botId, type])).rows;
}

/** Condição de grupo alcançado por uma punição global do tipo informado. */
export const globalScope = (community: string, type: string) => `CASE WHEN ${community}.is_vip THEN ${type} = 'ban' ELSE EXISTS (
  SELECT 1 FROM bot_engine.tb_comunidade_bot_setting ms JOIN bot_engine.tb_bot mb ON mb.id_bot = ms.fk_id_bot AND mb.is_active AND mb.category = 'Moderação'
  WHERE ms.fk_id_comunidade = ${community}.id_comunidade AND ms.is_enabled) END`;
