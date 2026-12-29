import { pool } from '../../infra/database/postgres.config';
import { transaction } from '../../infra/database/transaction';
import { FACTS, KNOWN } from './fortcards.catalog';
import { recordChange } from './fortcards.changes';
import { CREW, readSettings, Source, SOURCES } from './fortcards.config';
import { fortcardsSiteImages } from './fortcards.site-images';

/** Como o card estava num backup. */
export interface BackupCard { source: Source; isAuto: boolean; needsReview: boolean }
export type Evidence = 'backup' | 'drawing' | 'catalog' | 'unproven';
export interface Recovered { id: number; name: string; source: Source; isAuto: boolean; needsReview: boolean; evidence: Evidence; changedAt: Date }
interface Candidate {
  id: number; cosmeticId: number; name: string; status: string; source: Source; needsReview: boolean; isReleased: boolean; isKnown: boolean; wasSold: boolean; hasShopHistory: boolean;
  drawnAs: Source | null; changedAt: Date;
}

/**
 * De onde cada card marcado por engano com a origem `wrong` veio de verdade. As fontes, da melhor para a pior: um backup, a última imagem
 * que os bots pediram antes da mudança (o pedido guarda a origem que o card tinha) e o catálogo. Sem prova nenhuma, a origem presumida
 * fica marcada para conferência em vez de passar por certa.
 */
export async function planRecovery(wrong: Source, backup?: Map<number, BackupCard>): Promise<Recovered[]> {
  const { autoRelease } = await readSettings();
  const { rows } = await pool.query<Candidate>(
    `${FACTS}, drawn AS (
       SELECT DISTINCT ON (k.id_card) k.id_card, SUBSTRING(j.payload->'images'->>'card.type' FROM 'types/([a-z]+)\\.webp$') AS source
       FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic
       JOIN gamification.tb_fortme_async_job j ON j.payload->'fields'->>'card.number' = '#' || k.id_card AND j.payload->'fields'->>'card.name' = c.name
       WHERE k.source = $4 AND j.created_at < k.updated_at ORDER BY k.id_card, j.created_at DESC)
     SELECT k.id_card AS id, k.fk_id_cosmetic AS "cosmeticId", c.name, k.status, fact.source, fact.needs_review AS "needsReview", fact.is_released AS "isReleased", fact.is_known AS "isKnown",
            EXISTS (SELECT 1 FROM cosmetics.tb_cosmetic_shop_appearance a WHERE a.fk_id_cosmetic = k.fk_id_cosmetic) AS "wasSold",
            EXISTS (SELECT 1 FROM cosmetics.tb_cosmetic_shop_appearance) AS "hasShopHistory", drawn.source AS "drawnAs", k.updated_at AS "changedAt"
     FROM gamification.tb_fortcards_card k JOIN cosmetics.tb_cosmetic c ON c.id_cosmetic = k.fk_id_cosmetic JOIN fact ON fact.id_cosmetic = k.fk_id_cosmetic
     LEFT JOIN drawn ON drawn.id_card = k.id_card
     WHERE k.source = $4 AND NOT k.is_auto AND fact.source <> $4 ORDER BY k.id_card`, [...KNOWN, wrong]);
  return rows.map((card): Recovered => {
    const base = { id: card.id, name: card.name, changedAt: card.changedAt };
    const saved = backup?.get(card.cosmeticId);
    if (saved) return { ...base, ...saved, evidence: 'backup' };
    const drawn = card.drawnAs && card.drawnAs !== wrong && card.drawnAs in SOURCES ? card.drawnAs : null;
    // Diferente do catálogo: foi alguém que escolheu, e a sincronização não pode desfazer.
    if (drawn && drawn !== card.source) return { ...base, source: drawn, isAuto: false, needsReview: false, evidence: 'drawing' };
    const isReleasedAlone = card.source === CREW ? autoRelease !== 'none' : card.isReleased && autoRelease === 'all';
    // Fora dos pacotinhos, ou pendente quando seria liberado: a situação é escolha de alguém. Voltar ao automático a mudaria.
    const isAuto = card.status !== 'hidden' && (!isReleasedAlone || card.status === 'available');
    // Um desenho igual ao catálogo não prova nada: a pessoa pode ter classificado o card depois dele.
    if (card.isKnown || card.wasSold || !card.isReleased || !card.hasShopHistory) {
      return { ...base, source: card.source, isAuto, needsReview: card.needsReview && card.isReleased, evidence: drawn ? 'drawing' : 'catalog' };
    }
    return { ...base, source: card.source, isAuto: false, needsReview: true, evidence: 'unproven' };
  });
}

/** Grava a origem recuperada. Só ela muda: número, id, situação, preço e álbuns ficam como estão. Entra no histórico e pode ser desfeita. */
export async function recoverSources(wrong: Source, cards: Recovered[]): Promise<number> {
  const { result } = await transaction((client) => recordChange(
    client, { action: 'recover', summary: `Origem recuperada dos cards marcados como “${SOURCES[wrong]}”`, userId: null },
    { ids: 'SELECT UNNEST($1::int[]) AS id_card', values: [cards.map((card) => card.id)] },
    // Um card que alguém corrigiu enquanto isso já não tem a origem errada e fica como está.
    () => client.query(
      `UPDATE gamification.tb_fortcards_card k SET source = c.source, is_auto = c."isAuto", needs_review = c."needsReview", updated_at = NOW()
       FROM jsonb_to_recordset($1::jsonb) AS c(id int, source text, "isAuto" boolean, "needsReview" boolean) WHERE k.id_card = c.id AND k.source = $2`, [JSON.stringify(cards), wrong])));
  fortcardsSiteImages.wake();
  return result.rowCount ?? 0;
}
