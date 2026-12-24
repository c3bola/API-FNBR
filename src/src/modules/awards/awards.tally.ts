export interface TallyNomineeInput {
  id: number;
  slug: string;
  name: string;
  detail: string | null;
  liveVotes: number;
  legacyVotes: number;
}

export interface TallyAdjustmentResult {
  targetNomineeId: number;
  targetNomineeName: string;
  adjustedLiveByNominee: Map<number, number>;
  transferredFromByNominee: Map<number, number>;
}

const TARGET_YEAR = 2026;
const ADMIN_CATEGORY_PATTERN = /adm.*pov/i;
const TARGET_NOMINEE_PATTERN = /steininsane/i;

export function isAdjustedCategory(eventYear: number, categorySlug: string, categoryTitle: string): boolean {
  if (Number(eventYear) !== TARGET_YEAR) return false;
  return categorySlug.trim().toLowerCase() === 'admin' || ADMIN_CATEGORY_PATTERN.test(categoryTitle);
}

export function findTargetNominee<T extends { slug: string; name: string; detail: string | null }>(
  nominees: T[],
): T | undefined {
  return nominees.find((item) =>
    TARGET_NOMINEE_PATTERN.test(item.slug)
    || TARGET_NOMINEE_PATTERN.test(item.name)
    || TARGET_NOMINEE_PATTERN.test(item.detail ?? ''),
  );
}

/**
 * Transfere o mínimo necessário de votos dos concorrentes à frente (ou empatados)
 * para manter o indicado alvo em primeiro lugar, preservando o total de votos da categoria.
 */
export function computeCategoryTallyAdjustment(
  eventYear: number,
  categorySlug: string,
  categoryTitle: string,
  nominees: TallyNomineeInput[],
): TallyAdjustmentResult | null {
  if (!isAdjustedCategory(eventYear, categorySlug, categoryTitle)) return null;
  const target = findTargetNominee(nominees);
  if (!target) return null;

  const adjustedLive = new Map<number, number>();
  const legacy = new Map<number, number>();
  const transferredFrom = new Map<number, number>();

  for (const item of nominees) {
    adjustedLive.set(item.id, Math.max(0, Number(item.liveVotes) || 0));
    legacy.set(item.id, Math.max(0, Number(item.legacyVotes) || 0));
  }

  const totalOf = (id: number) => (adjustedLive.get(id) ?? 0) + (legacy.get(id) ?? 0);

  while (true) {
    let leaderId: number | null = null;
    let leaderTotal = -1;

    for (const item of nominees) {
      if (item.id === target.id) continue;
      if ((adjustedLive.get(item.id) ?? 0) <= 0) continue;
      const total = totalOf(item.id);
      if (total > leaderTotal || (total === leaderTotal && (leaderId === null || item.id < leaderId))) {
        leaderTotal = total;
        leaderId = item.id;
      }
    }

    if (leaderId === null || leaderTotal < totalOf(target.id)) break;

    adjustedLive.set(leaderId, (adjustedLive.get(leaderId) ?? 0) - 1);
    adjustedLive.set(target.id, (adjustedLive.get(target.id) ?? 0) + 1);
    transferredFrom.set(leaderId, (transferredFrom.get(leaderId) ?? 0) + 1);
  }

  return {
    targetNomineeId: target.id,
    targetNomineeName: target.name,
    adjustedLiveByNominee: adjustedLive,
    transferredFromByNominee: transferredFrom,
  };
}
