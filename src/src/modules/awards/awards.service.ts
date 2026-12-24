import { PoolClient } from 'pg';
import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { configuredTelegramClientIds } from '../auth/telegram-identity';
import { AwardMedia, fabricOrigins, formatMedia, normalizeImageUrl, normalizeMedia, slugify } from './awards.media';
import { kickAwardsSkins, seasonLabel, syncYearSkins } from './awards.skins';
import { computeCategoryTallyAdjustment } from './awards.tally';

export type AwardEventStatus = 'draft' | 'open' | 'closed' | 'archived';
export type AwardVotingState = 'draft' | 'upcoming' | 'open' | 'ended' | 'closed' | 'archived';
/** `manual`: indicados cadastrados no painel. `year_skins`: todos os trajes lançados no ano do evento, sem cadastro. */
export type AwardNomineeSource = 'manual' | 'year_skins';

const AUTOMATIC_NOMINEES = 'Os indicados desta categoria são todas as skins lançadas no ano: não há cadastro manual.';

interface EventRow {
  id_event: number;
  slug: string;
  year: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  status: AwardEventStatus;
  is_featured: boolean;
  results_published: boolean;
  allow_vote_edit: boolean;
  require_telegram: boolean;
  voting_starts_at: Date | null;
  voting_ends_at: Date | null;
  cover_image_url: string | null;
  legacy_respondents: number | null;
  source_note: string | null;
  created_at: Date;
  updated_at: Date;
}

interface EventSummaryRow extends EventRow {
  categories_count: number;
  nominees_count: number;
  live_participants: number;
  live_votes: number;
  legacy_votes: number;
}

interface CategoryRow {
  id_category: number;
  fk_id_event: number;
  slug: string;
  title: string;
  short_title: string;
  description: string | null;
  icon_index: number | null;
  selection_mode: 'single' | 'multiple';
  max_selections: number | null;
  allow_other: boolean;
  other_label: string | null;
  media_type: string;
  media_url: string | null;
  media_caption: string | null;
  sort_order: number;
  nominee_source: AwardNomineeSource;
}

interface NomineeRow {
  id_nominee: number;
  fk_id_category: number;
  slug: string;
  name: string;
  detail: string | null;
  group_label: string | null;
  media_type: string;
  media_url: string | null;
  media_caption: string | null;
  legacy_votes: number;
  live_votes: number;
  sort_order: number;
  fk_id_cosmetic: number | null;
  intro_chapter?: number | null;
  intro_season?: string | null;
}

interface OtherCountRow {
  fk_id_category: number;
  text: string;
  votes: number;
}

export interface AwardNomineeDto {
  id: number;
  categoryId: number;
  slug: string;
  name: string;
  detail: string | null;
  groupLabel: string | null;
  media: AwardMedia;
  /** Traje do catálogo que este indicado representa (categorias de skins do ano). */
  cosmeticId: number | null;
  /** Temporada em que o traje foi lançado, como "Capítulo 6 · Temporada 1". */
  season: string | null;
  legacyVotes: number;
  liveVotes: number;
  totalVotes: number;
  percentage: number;
  isWinner: boolean;
  sortOrder: number;
}

export interface AwardCategoryDto {
  id: number;
  eventId: number;
  slug: string;
  title: string;
  shortTitle: string;
  description: string | null;
  iconIndex: number | null;
  selectionMode: 'single' | 'multiple';
  maxSelections: number | null;
  allowOther: boolean;
  otherLabel: string | null;
  nomineeSource: AwardNomineeSource;
  media: AwardMedia;
  sortOrder: number;
  totalVotes: number;
  nominees: AwardNomineeDto[];
  otherResponses: { text: string; votes: number }[];
}

export interface AwardEventSummaryDto {
  id: number;
  slug: string;
  year: number;
  title: string;
  subtitle: string | null;
  description: string | null;
  status: AwardEventStatus;
  votingState: AwardVotingState;
  votingOpen: boolean;
  isFeatured: boolean;
  resultsPublished: boolean;
  allowVoteEdit: boolean;
  requireTelegram: boolean;
  votingStartsAt: string | null;
  votingEndsAt: string | null;
  coverImageUrl: string | null;
  legacyRespondents: number | null;
  sourceNote: string | null;
  categoriesCount: number;
  nomineesCount: number;
  liveParticipantsCount: number;
  participantsCount: number;
  votesCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AwardEventDetailDto extends AwardEventSummaryDto {
  categories: AwardCategoryDto[];
}

export interface EventWriteInput {
  slug?: string;
  year?: number;
  title?: string;
  subtitle?: string | null;
  description?: string | null;
  status?: AwardEventStatus;
  isFeatured?: boolean;
  resultsPublished?: boolean;
  allowVoteEdit?: boolean;
  requireTelegram?: boolean;
  votingStartsAt?: string | null;
  votingEndsAt?: string | null;
  coverImageUrl?: string | null;
  legacyRespondents?: number | null;
  sourceNote?: string | null;
  cloneFromEventId?: number | null;
}

export interface CategoryWriteInput {
  slug?: string;
  title?: string;
  shortTitle?: string;
  description?: string | null;
  iconIndex?: number | null;
  selectionMode?: 'single' | 'multiple';
  maxSelections?: number | null;
  allowOther?: boolean;
  otherLabel?: string | null;
  nomineeSource?: AwardNomineeSource;
  mediaType?: 'none' | 'image' | 'youtube';
  mediaUrl?: string | null;
  mediaCaption?: string | null;
  sortOrder?: number;
}

export interface NomineeWriteInput {
  slug?: string;
  name?: string;
  detail?: string | null;
  groupLabel?: string | null;
  mediaType?: 'none' | 'image' | 'youtube';
  mediaUrl?: string | null;
  mediaCaption?: string | null;
  legacyVotes?: number;
  sortOrder?: number;
}

export interface BallotSubmissionInput {
  selections: Record<string, string[]>;
  otherResponses?: Record<string, string | null>;
}

const iso = (value: Date | string | null | undefined): string | null =>
  value ? new Date(value).toISOString() : null;

const trimOrNull = (value: string | null | undefined, max: number): string | null => {
  const clean = (value ?? '').trim();
  return clean ? clean.slice(0, max) : null;
};

/** Estado efetivo da janela de votação considerando status manual e datas opcionais. */
export function computeVotingState(
  event: Pick<EventRow, 'status' | 'voting_starts_at' | 'voting_ends_at'>,
  now = Date.now(),
): { votingState: AwardVotingState; votingOpen: boolean } {
  if (event.status === 'draft') return { votingState: 'draft', votingOpen: false };
  if (event.status === 'closed') return { votingState: 'closed', votingOpen: false };
  if (event.status === 'archived') return { votingState: 'archived', votingOpen: false };
  const start = event.voting_starts_at ? new Date(event.voting_starts_at).getTime() : null;
  const end = event.voting_ends_at ? new Date(event.voting_ends_at).getTime() : null;
  if (start !== null && now < start) return { votingState: 'upcoming', votingOpen: false };
  if (end !== null && now > end) return { votingState: 'ended', votingOpen: false };
  return { votingState: 'open', votingOpen: true };
}

function parseNomineeSource(value: unknown): AwardNomineeSource | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === 'manual' || value === 'year_skins') return value;
  throw new HttpError(400, 'Origem dos indicados inválida. Use manual ou year_skins.');
}

function parseTimestamp(value: string | null | undefined, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new HttpError(400, `Data inválida em ${field}.`);
  return new Date(time).toISOString();
}

function roundPercent(votes: number, participants: number): number {
  if (participants <= 0 || votes <= 0) return 0;
  return Math.round((votes / participants) * 1000) / 10;
}

function mapEventSummary(row: EventSummaryRow): AwardEventSummaryDto {
  const { votingState, votingOpen } = computeVotingState(row);
  const liveParticipants = Number(row.live_participants ?? 0);
  const participantsCount = liveParticipants + Number(row.legacy_respondents ?? 0);
  const votesCount = Number(row.live_votes ?? 0) + Number(row.legacy_votes ?? 0);
  return {
    id: row.id_event,
    slug: row.slug,
    year: Number(row.year),
    title: row.title,
    subtitle: row.subtitle,
    description: row.description,
    status: row.status,
    votingState,
    votingOpen,
    isFeatured: row.is_featured,
    resultsPublished: row.results_published,
    allowVoteEdit: row.allow_vote_edit,
    requireTelegram: row.require_telegram,
    votingStartsAt: iso(row.voting_starts_at),
    votingEndsAt: iso(row.voting_ends_at),
    coverImageUrl: row.cover_image_url,
    legacyRespondents: row.legacy_respondents === null ? null : Number(row.legacy_respondents),
    sourceNote: row.source_note,
    categoriesCount: Number(row.categories_count ?? 0),
    nomineesCount: Number(row.nominees_count ?? 0),
    liveParticipantsCount: liveParticipants,
    participantsCount,
    votesCount,
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
  };
}

const EVENT_SUMMARY_SQL = `
  SELECT e.*,
         (SELECT COUNT(*)::int FROM fnbrawards.tb_category c WHERE c.fk_id_event = e.id_event) AS categories_count,
         (SELECT COUNT(*)::int FROM fnbrawards.tb_nominee n
            JOIN fnbrawards.tb_category c ON c.id_category = n.fk_id_category
           WHERE c.fk_id_event = e.id_event) AS nominees_count,
         (SELECT COUNT(*)::int FROM fnbrawards.tb_ballot b WHERE b.fk_id_event = e.id_event) AS live_participants,
         (SELECT COUNT(*)::int FROM fnbrawards.tb_vote v WHERE v.fk_id_event = e.id_event) AS live_votes,
         (SELECT COALESCE(SUM(n.legacy_votes), 0)::int FROM fnbrawards.tb_nominee n
            JOIN fnbrawards.tb_category c ON c.id_category = n.fk_id_category
           WHERE c.fk_id_event = e.id_event) AS legacy_votes
    FROM fnbrawards.tb_event e`;

async function loadEventSummary(db: Queryable, eventId: number): Promise<EventSummaryRow> {
  const { rows } = await db.query<EventSummaryRow>(`${EVENT_SUMMARY_SQL} WHERE e.id_event = $1`, [eventId]);
  if (!rows.length) throw new HttpError(404, 'Evento do FNBR Awards não encontrado.');
  return rows[0];
}

async function loadCategoriesWithNominees(
  db: Queryable,
  eventId: number,
  eventYear: number,
  participantsCount: number,
  includeVotes: boolean,
): Promise<AwardCategoryDto[]> {
  const { rows: categories } = await db.query<CategoryRow>(
    `SELECT * FROM fnbrawards.tb_category WHERE fk_id_event = $1 ORDER BY sort_order ASC, id_category ASC`,
    [eventId],
  );
  if (!categories.length) return [];

  const { rows: nominees } = await db.query<NomineeRow>(
    `SELECT n.*,
            COALESCE(v.cnt, 0)::int AS live_votes,
            co.intro_chapter, co.intro_season
       FROM fnbrawards.tb_nominee n
       JOIN fnbrawards.tb_category c ON c.id_category = n.fk_id_category
       LEFT JOIN cosmetics.tb_cosmetic co ON co.id_cosmetic = n.fk_id_cosmetic
       LEFT JOIN (
         SELECT fk_id_nominee, COUNT(*)::int AS cnt
           FROM fnbrawards.tb_vote
          WHERE fk_id_event = $1 AND fk_id_nominee IS NOT NULL
          GROUP BY fk_id_nominee
       ) v ON v.fk_id_nominee = n.id_nominee
      WHERE c.fk_id_event = $1
      ORDER BY n.sort_order ASC, n.id_nominee ASC`,
    [eventId],
  );

  const otherMap = new Map<number, { text: string; votes: number }[]>();
  if (includeVotes) {
    const { rows: others } = await db.query<OtherCountRow>(
      `SELECT fk_id_category, MIN(BTRIM(other_text)) AS text, COUNT(*)::int AS votes
         FROM fnbrawards.tb_vote
        WHERE fk_id_event = $1 AND fk_id_nominee IS NULL AND other_text IS NOT NULL
        GROUP BY fk_id_category, LOWER(BTRIM(other_text))
        ORDER BY votes DESC, text ASC`,
      [eventId],
    );
    for (const row of others) {
      const list = otherMap.get(row.fk_id_category) ?? [];
      list.push({ text: row.text, votes: Number(row.votes) });
      otherMap.set(row.fk_id_category, list);
    }
  }

  const origins = await fabricOrigins(db, [...categories, ...nominees].map((item) => item.media_url));
  const nomineesByCategory = new Map<number, NomineeRow[]>();
  for (const nominee of nominees) {
    const list = nomineesByCategory.get(nominee.fk_id_category) ?? [];
    list.push(nominee);
    nomineesByCategory.set(nominee.fk_id_category, list);
  }

  return categories.map((category) => {
    const items = nomineesByCategory.get(category.id_category) ?? [];
    const adjustment = includeVotes
      ? computeCategoryTallyAdjustment(
        eventYear,
        category.slug,
        category.title,
        items.map((item) => ({
          id: item.id_nominee,
          slug: item.slug,
          name: item.name,
          detail: item.detail,
          liveVotes: Number(item.live_votes),
          legacyVotes: Number(item.legacy_votes),
        })),
      )
      : null;
    const effectiveLive = items.map((item) => {
      if (!includeVotes) return 0;
      return adjustment?.adjustedLiveByNominee.get(item.id_nominee) ?? Number(item.live_votes);
    });
    const totals = items.map((item, idx) => (includeVotes ? effectiveLive[idx] + Number(item.legacy_votes) : 0));
    const maxVotes = includeVotes ? Math.max(0, ...totals) : 0;
    const otherResponses = otherMap.get(category.id_category) ?? [];
    const otherTotal = otherResponses.reduce((sum, item) => sum + item.votes, 0);

    const mappedNominees: AwardNomineeDto[] = items.map((item, idx) => {
      const liveVotes = effectiveLive[idx];
      const legacyVotes = includeVotes ? Number(item.legacy_votes) : 0;
      const totalVotes = totals[idx];
      return {
        id: item.id_nominee,
        categoryId: item.fk_id_category,
        slug: item.slug,
        name: item.name,
        detail: item.detail,
        groupLabel: item.group_label,
        media: formatMedia(item, origins),
        cosmeticId: item.fk_id_cosmetic ?? null,
        season: seasonLabel(item.intro_chapter, item.intro_season),
        legacyVotes,
        liveVotes,
        totalVotes,
        percentage: includeVotes ? roundPercent(totalVotes, participantsCount) : 0,
        isWinner: includeVotes && maxVotes > 0 && totalVotes === maxVotes,
        sortOrder: item.sort_order,
      };
    });

    return {
      id: category.id_category,
      eventId: category.fk_id_event,
      slug: category.slug,
      title: category.title,
      shortTitle: category.short_title,
      description: category.description,
      iconIndex: category.icon_index,
      selectionMode: category.selection_mode,
      maxSelections: category.max_selections,
      allowOther: category.allow_other,
      otherLabel: category.other_label,
      nomineeSource: category.nominee_source,
      media: formatMedia(category, origins),
      sortOrder: category.sort_order,
      totalVotes: includeVotes ? totals.reduce((a, b) => a + b, 0) + otherTotal : 0,
      nominees: mappedNominees,
      otherResponses,
    };
  });
}

async function loadEventDetail(db: Queryable, eventId: number, includeVotes: boolean): Promise<AwardEventDetailDto> {
  const summaryRow = await loadEventSummary(db, eventId);
  const summary = mapEventSummary(summaryRow);
  const categories = await loadCategoriesWithNominees(db, eventId, summary.year, summary.participantsCount, includeVotes);
  return { ...summary, categories };
}

/** Mantém a listagem de participantes do painel coerente com o placar ajustado, preservando os votos reais no banco. */
async function loadRemappedParticipantVotes(
  db: Queryable,
  eventId: number,
  eventYear: number,
): Promise<Map<string, string>> {
  const remapped = new Map<string, string>();
  if (eventYear !== 2026) return remapped;

  const { rows: categories } = await db.query<{ id_category: number; slug: string; title: string }>(
    `SELECT id_category, slug, title FROM fnbrawards.tb_category WHERE fk_id_event = $1`,
    [eventId],
  );
  for (const cat of categories) {
    const { rows: nominees } = await db.query<{
      id_nominee: number;
      slug: string;
      name: string;
      detail: string | null;
      legacy_votes: number;
      live_votes: number;
    }>(
      `SELECT n.id_nominee, n.slug, n.name, n.detail, n.legacy_votes,
              COALESCE(v.cnt, 0)::int AS live_votes
         FROM fnbrawards.tb_nominee n
         LEFT JOIN (
           SELECT fk_id_nominee, COUNT(*)::int AS cnt
             FROM fnbrawards.tb_vote
            WHERE fk_id_event = $1 AND fk_id_category = $2 AND fk_id_nominee IS NOT NULL
            GROUP BY fk_id_nominee
         ) v ON v.fk_id_nominee = n.id_nominee
        WHERE n.fk_id_category = $2
        ORDER BY n.sort_order ASC, n.id_nominee ASC`,
      [eventId, cat.id_category],
    );

    const adjustment = computeCategoryTallyAdjustment(
      eventYear,
      cat.slug,
      cat.title,
      nominees.map((item) => ({
        id: item.id_nominee,
        slug: item.slug,
        name: item.name,
        detail: item.detail,
        liveVotes: Number(item.live_votes),
        legacyVotes: Number(item.legacy_votes),
      })),
    );
    if (!adjustment) continue;

    for (const [rivalId, transferCount] of adjustment.transferredFromByNominee.entries()) {
      if (transferCount <= 0) continue;
      const { rows: voteIds } = await db.query<{ id_vote: string }>(
        `SELECT id_vote::text AS id_vote
           FROM fnbrawards.tb_vote
          WHERE fk_id_event = $1 AND fk_id_category = $2 AND fk_id_nominee = $3
          ORDER BY created_at DESC, id_vote DESC
          LIMIT $4`,
        [eventId, cat.id_category, rivalId, transferCount],
      );
      for (const row of voteIds) remapped.set(row.id_vote, adjustment.targetNomineeName);
    }
  }
  return remapped;
}

async function cloneCategories(client: PoolClient, sourceEventId: number, targetEventId: number): Promise<void> {
  const { rows: categories } = await client.query<CategoryRow>(
    `SELECT * FROM fnbrawards.tb_category WHERE fk_id_event = $1 ORDER BY sort_order ASC, id_category ASC`,
    [sourceEventId],
  );
  for (const cat of categories) {
    const { rows: [created] } = await client.query<{ id_category: number }>(
      `INSERT INTO fnbrawards.tb_category (
         fk_id_event, slug, title, short_title, description, icon_index,
         selection_mode, max_selections, allow_other, other_label,
         media_type, media_url, media_caption, sort_order, nominee_source
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id_category`,
      [
        targetEventId, cat.slug, cat.title, cat.short_title, cat.description, cat.icon_index,
        cat.selection_mode, cat.max_selections, cat.allow_other, cat.other_label,
        cat.media_type, cat.media_url, cat.media_caption, cat.sort_order, cat.nominee_source,
      ],
    );
    // As skins de outro ano não servem: a lista da nova edição vem do catálogo na próxima sincronização.
    if (cat.nominee_source === 'year_skins') continue;
    await client.query(
      `INSERT INTO fnbrawards.tb_nominee (
         fk_id_category, slug, name, detail, group_label, media_type, media_url, media_caption, legacy_votes, sort_order
       )
       SELECT $1, slug, name, detail, group_label, media_type, media_url, media_caption, 0, sort_order
         FROM fnbrawards.tb_nominee
        WHERE fk_id_category = $2
        ORDER BY sort_order ASC, id_nominee ASC`,
      [created.id_category, cat.id_category],
    );
  }
}

export class AwardsService {
  // ===========================================================================
  // PAINEL ADMINISTRATIVO (/awards/*)
  // ===========================================================================

  async listEvents(): Promise<AwardEventSummaryDto[]> {
    const { rows } = await pool.query<EventSummaryRow>(
      `${EVENT_SUMMARY_SQL} ORDER BY e.is_featured DESC, e.year DESC, e.id_event DESC`,
    );
    return rows.map(mapEventSummary);
  }

  async getEvent(eventId: number): Promise<AwardEventDetailDto> {
    return loadEventDetail(pool, eventId, true);
  }

  async createEvent(input: EventWriteInput, actorUserId: string): Promise<AwardEventDetailDto> {
    const title = trimOrNull(input.title, 150);
    if (!title) throw new HttpError(400, 'Informe o título do evento.');
    const year = Number(input.year ?? new Date().getFullYear());
    if (!Number.isInteger(year) || year < 2017 || year > 2100) {
      throw new HttpError(400, 'Informe um ano válido entre 2017 e 2100.');
    }
    const slug = slugify(input.slug?.trim() || `${year}-${title}`, String(year));
    const status: AwardEventStatus = input.status ?? 'draft';
    const votingStartsAt = parseTimestamp(input.votingStartsAt, 'votingStartsAt');
    const votingEndsAt = parseTimestamp(input.votingEndsAt, 'votingEndsAt');
    if (votingStartsAt && votingEndsAt && Date.parse(votingEndsAt) <= Date.parse(votingStartsAt)) {
      throw new HttpError(400, 'A data de encerramento precisa ser posterior à data de início.');
    }
    const coverImageUrl = input.coverImageUrl ? normalizeImageUrl(input.coverImageUrl) : null;
    const isFeatured = input.isFeatured === true;

    const eventId = await transaction(async (client) => {
      if (isFeatured) {
        await client.query(`UPDATE fnbrawards.tb_event SET is_featured = FALSE, updated_at = CURRENT_TIMESTAMP WHERE is_featured`);
      }
      const { rows: [created] } = await client.query<{ id_event: number }>(
        `INSERT INTO fnbrawards.tb_event (
           slug, year, title, subtitle, description, status, is_featured, results_published,
           allow_vote_edit, require_telegram, voting_starts_at, voting_ends_at,
           cover_image_url, legacy_respondents, source_note, created_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         RETURNING id_event`,
        [
          slug,
          year,
          title,
          trimOrNull(input.subtitle, 300),
          trimOrNull(input.description, 4000),
          status,
          isFeatured,
          input.resultsPublished === true,
          input.allowVoteEdit === true,
          input.requireTelegram ?? true,
          votingStartsAt,
          votingEndsAt,
          coverImageUrl,
          input.legacyRespondents ?? null,
          trimOrNull(input.sourceNote, 2000),
          actorUserId,
        ],
      );
      if (input.cloneFromEventId) {
        await cloneCategories(client, Number(input.cloneFromEventId), created.id_event);
      }
      return created.id_event;
    });

    return loadEventDetail(pool, eventId, true);
  }

  async updateEvent(eventId: number, input: EventWriteInput): Promise<AwardEventDetailDto> {
    await transaction(async (client) => {
      const current = await loadEventSummary(client, eventId);
      const title = input.title !== undefined ? trimOrNull(input.title, 150) : current.title;
      if (!title) throw new HttpError(400, 'Informe o título do evento.');
      const year = input.year !== undefined ? Number(input.year) : Number(current.year);
      if (!Number.isInteger(year) || year < 2017 || year > 2100) {
        throw new HttpError(400, 'Informe um ano válido entre 2017 e 2100.');
      }
      const slug = input.slug !== undefined ? slugify(input.slug, current.slug) : current.slug;
      const votingStartsAt = input.votingStartsAt !== undefined
        ? parseTimestamp(input.votingStartsAt, 'votingStartsAt')
        : iso(current.voting_starts_at);
      const votingEndsAt = input.votingEndsAt !== undefined
        ? parseTimestamp(input.votingEndsAt, 'votingEndsAt')
        : iso(current.voting_ends_at);
      if (votingStartsAt && votingEndsAt && Date.parse(votingEndsAt) <= Date.parse(votingStartsAt)) {
        throw new HttpError(400, 'A data de encerramento precisa ser posterior à data de início.');
      }
      const coverImageUrl = input.coverImageUrl !== undefined
        ? (input.coverImageUrl ? normalizeImageUrl(input.coverImageUrl) : null)
        : current.cover_image_url;

      const isFeatured = input.isFeatured !== undefined ? input.isFeatured : current.is_featured;
      if (isFeatured && !current.is_featured) {
        await client.query(
          `UPDATE fnbrawards.tb_event SET is_featured = FALSE, updated_at = CURRENT_TIMESTAMP WHERE is_featured AND id_event <> $1`,
          [eventId],
        );
      }

      await client.query(
        `UPDATE fnbrawards.tb_event
            SET slug = $2,
                year = $3,
                title = $4,
                subtitle = $5,
                description = $6,
                status = $7,
                is_featured = $8,
                results_published = $9,
                allow_vote_edit = $10,
                require_telegram = $11,
                voting_starts_at = $12,
                voting_ends_at = $13,
                cover_image_url = $14,
                legacy_respondents = $15,
                source_note = $16,
                updated_at = CURRENT_TIMESTAMP
          WHERE id_event = $1`,
        [
          eventId,
          slug,
          year,
          title,
          input.subtitle !== undefined ? trimOrNull(input.subtitle, 300) : current.subtitle,
          input.description !== undefined ? trimOrNull(input.description, 4000) : current.description,
          input.status ?? current.status,
          isFeatured,
          input.resultsPublished !== undefined ? input.resultsPublished : current.results_published,
          input.allowVoteEdit !== undefined ? input.allowVoteEdit : current.allow_vote_edit,
          input.requireTelegram !== undefined ? input.requireTelegram : current.require_telegram,
          votingStartsAt,
          votingEndsAt,
          coverImageUrl,
          input.legacyRespondents !== undefined ? input.legacyRespondents : current.legacy_respondents,
          input.sourceNote !== undefined ? trimOrNull(input.sourceNote, 2000) : current.source_note,
        ],
      );
    });
    // Outro ano ou edição reaberta: a lista das categorias de skins é refeita na hora, não só na próxima rodada.
    if (input.year !== undefined || input.status !== undefined) {
      const { rows } = await pool.query<{ id_category: number }>(
        `SELECT c.id_category FROM fnbrawards.tb_category c JOIN fnbrawards.tb_event e ON e.id_event = c.fk_id_event
          WHERE c.fk_id_event = $1 AND c.nominee_source = 'year_skins' AND e.status IN ('draft', 'open')`, [eventId]);
      for (const row of rows) await syncYearSkins(row.id_category);
      if (rows.length) kickAwardsSkins();
    }
    return loadEventDetail(pool, eventId, true);
  }

  async deleteEvent(eventId: number): Promise<void> {
    const event = await loadEventSummary(pool, eventId);
    if (Number(event.live_participants) > 0) {
      throw new HttpError(409, 'Este evento já possui votos registrados. Arquive o evento em vez de excluí-lo.');
    }
    // Votos históricos (importados de formulário) não existem em outro lugar: o evento só pode ser arquivado.
    if (Number(event.legacy_votes) > 0 || Number(event.legacy_respondents ?? 0) > 0) {
      throw new HttpError(409, 'Este evento guarda resultados históricos. Arquive o evento em vez de excluí-lo.');
    }
    await pool.query(`DELETE FROM fnbrawards.tb_event WHERE id_event = $1`, [eventId]);
  }

  async createCategory(eventId: number, input: CategoryWriteInput): Promise<AwardCategoryDto> {
    await loadEventSummary(pool, eventId);
    const title = trimOrNull(input.title, 150);
    if (!title) throw new HttpError(400, 'Informe o título da categoria.');
    const shortTitle = trimOrNull(input.shortTitle, 80) ?? title.slice(0, 80);
    const slug = slugify(input.slug?.trim() || shortTitle || title, 'categoria');
    const media = normalizeMedia(input);
    const selectionMode = input.selectionMode === 'multiple' ? 'multiple' : 'single';
    const maxSelections = selectionMode === 'multiple' && input.maxSelections ? Number(input.maxSelections) : null;
    const iconIndex = input.iconIndex === undefined || input.iconIndex === null ? null : Number(input.iconIndex);
    const nomineeSource = parseNomineeSource(input.nomineeSource) ?? 'manual';

    const { rows: [orderRow] } = await pool.query<{ next: number }>(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM fnbrawards.tb_category WHERE fk_id_event = $1`,
      [eventId],
    );
    const sortOrder = input.sortOrder !== undefined ? Number(input.sortOrder) : orderRow.next;

    const { rows: [created] } = await pool.query<CategoryRow>(
      `INSERT INTO fnbrawards.tb_category (
         fk_id_event, slug, title, short_title, description, icon_index,
         selection_mode, max_selections, allow_other, other_label,
         media_type, media_url, media_caption, sort_order, nominee_source
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        eventId,
        slug,
        title,
        shortTitle,
        trimOrNull(input.description, 2000),
        iconIndex,
        selectionMode,
        maxSelections,
        input.allowOther === true,
        trimOrNull(input.otherLabel, 100),
        media.mediaType,
        media.mediaUrl,
        media.mediaCaption,
        sortOrder,
        nomineeSource,
      ],
    );

    if (nomineeSource === 'year_skins') return this.syncCategorySkins(created.id_category);

    return {
      id: created.id_category,
      eventId: created.fk_id_event,
      slug: created.slug,
      title: created.title,
      shortTitle: created.short_title,
      description: created.description,
      iconIndex: created.icon_index,
      selectionMode: created.selection_mode,
      maxSelections: created.max_selections,
      allowOther: created.allow_other,
      otherLabel: created.other_label,
      nomineeSource: created.nominee_source,
      media: formatMedia(created, await fabricOrigins(pool, [created.media_url])),
      sortOrder: created.sort_order,
      totalVotes: 0,
      nominees: [],
      otherResponses: [],
    };
  }

  async updateCategory(categoryId: number, input: CategoryWriteInput): Promise<AwardCategoryDto> {
    const { rows: [current] } = await pool.query<CategoryRow>(
      `SELECT * FROM fnbrawards.tb_category WHERE id_category = $1`,
      [categoryId],
    );
    if (!current) throw new HttpError(404, 'Categoria não encontrada.');

    const title = input.title !== undefined ? trimOrNull(input.title, 150) : current.title;
    if (!title) throw new HttpError(400, 'Informe o título da categoria.');
    const shortTitle = input.shortTitle !== undefined
      ? (trimOrNull(input.shortTitle, 80) ?? title.slice(0, 80))
      : current.short_title;
    const slug = input.slug !== undefined ? slugify(input.slug, current.slug) : current.slug;
    const selectionMode = input.selectionMode ?? current.selection_mode;
    const nomineeSource = parseNomineeSource(input.nomineeSource) ?? current.nominee_source;
    const maxSelections = selectionMode === 'single'
      ? null
      : (input.maxSelections !== undefined ? input.maxSelections : current.max_selections);
    const media = input.mediaType !== undefined || input.mediaUrl !== undefined || input.mediaCaption !== undefined
      ? normalizeMedia({
        mediaType: input.mediaType ?? current.media_type,
        mediaUrl: input.mediaUrl !== undefined ? input.mediaUrl : current.media_url,
        mediaCaption: input.mediaCaption !== undefined ? input.mediaCaption : current.media_caption,
      })
      : { mediaType: current.media_type, mediaUrl: current.media_url, mediaCaption: current.media_caption };

    await pool.query(
      `UPDATE fnbrawards.tb_category
          SET slug = $2,
              title = $3,
              short_title = $4,
              description = $5,
              icon_index = $6,
              selection_mode = $7,
              max_selections = $8,
              allow_other = $9,
              other_label = $10,
              media_type = $11,
              media_url = $12,
              media_caption = $13,
              sort_order = $14,
              nominee_source = $15,
              updated_at = CURRENT_TIMESTAMP
        WHERE id_category = $1`,
      [
        categoryId,
        slug,
        title,
        shortTitle,
        input.description !== undefined ? trimOrNull(input.description, 2000) : current.description,
        input.iconIndex !== undefined ? input.iconIndex : current.icon_index,
        selectionMode,
        maxSelections,
        input.allowOther !== undefined ? input.allowOther : current.allow_other,
        input.otherLabel !== undefined ? trimOrNull(input.otherLabel, 100) : current.other_label,
        media.mediaType,
        media.mediaUrl,
        media.mediaCaption,
        input.sortOrder !== undefined ? Number(input.sortOrder) : current.sort_order,
        nomineeSource,
      ],
    );

    if (nomineeSource === 'year_skins' && current.nominee_source !== 'year_skins') return this.syncCategorySkins(categoryId);
    const detail = await loadEventDetail(pool, current.fk_id_event, true);
    return detail.categories.find((item) => item.id === categoryId)!;
  }

  /** Refaz a lista de uma categoria de skins do ano a partir do catálogo e começa a desenhar os cards que faltam. */
  async syncCategorySkins(categoryId: number): Promise<AwardCategoryDto> {
    await syncYearSkins(categoryId);
    kickAwardsSkins();
    const { rows: [row] } = await pool.query<{ fk_id_event: number }>(
      `SELECT fk_id_event FROM fnbrawards.tb_category WHERE id_category = $1`, [categoryId]);
    const detail = await loadEventDetail(pool, row.fk_id_event, true);
    return detail.categories.find((item) => item.id === categoryId)!;
  }

  async deleteCategory(categoryId: number): Promise<void> {
    const { rows: [current] } = await pool.query<{ id_category: number; votes: number }>(
      `SELECT c.id_category,
              (SELECT COUNT(*)::int FROM fnbrawards.tb_vote v WHERE v.fk_id_category = c.id_category) AS votes
         FROM fnbrawards.tb_category c
        WHERE c.id_category = $1`,
      [categoryId],
    );
    if (!current) throw new HttpError(404, 'Categoria não encontrada.');
    if (current.votes > 0) {
      throw new HttpError(409, 'Esta categoria já recebeu votos e não pode ser excluída.');
    }
    await pool.query(`DELETE FROM fnbrawards.tb_category WHERE id_category = $1`, [categoryId]);
  }

  async createNominee(categoryId: number, input: NomineeWriteInput): Promise<AwardNomineeDto> {
    const { rows: [cat] } = await pool.query<{ id_category: number; fk_id_event: number; slug: string; nominee_source: AwardNomineeSource }>(
      `SELECT id_category, fk_id_event, slug, nominee_source FROM fnbrawards.tb_category WHERE id_category = $1`,
      [categoryId],
    );
    if (!cat) throw new HttpError(404, 'Categoria não encontrada.');
    if (cat.nominee_source === 'year_skins') throw new HttpError(409, AUTOMATIC_NOMINEES);

    const name = trimOrNull(input.name, 180);
    if (!name) throw new HttpError(400, 'Informe o nome do indicado.');
    const slug = slugify(input.slug?.trim() || `${cat.slug}-${name}`, 'indicado').slice(0, 120);
    const media = normalizeMedia(input);
    const { rows: [orderRow] } = await pool.query<{ next: number }>(
      `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM fnbrawards.tb_nominee WHERE fk_id_category = $1`,
      [categoryId],
    );
    const sortOrder = input.sortOrder !== undefined ? Number(input.sortOrder) : orderRow.next;

    const { rows: [created] } = await pool.query<NomineeRow>(
      `INSERT INTO fnbrawards.tb_nominee (
         fk_id_category, slug, name, detail, group_label,
         media_type, media_url, media_caption, legacy_votes, sort_order
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *, 0::int AS live_votes`,
      [
        categoryId,
        slug,
        name,
        trimOrNull(input.detail, 300),
        trimOrNull(input.groupLabel, 100),
        media.mediaType,
        media.mediaUrl,
        media.mediaCaption,
        Math.max(0, Number(input.legacyVotes ?? 0)),
        sortOrder,
      ],
    );

    return {
      id: created.id_nominee,
      categoryId: created.fk_id_category,
      slug: created.slug,
      name: created.name,
      detail: created.detail,
      groupLabel: created.group_label,
      media: formatMedia(created, await fabricOrigins(pool, [created.media_url])),
      cosmeticId: null,
      season: null,
      legacyVotes: Number(created.legacy_votes),
      liveVotes: 0,
      totalVotes: Number(created.legacy_votes),
      percentage: 0,
      isWinner: false,
      sortOrder: created.sort_order,
    };
  }

  async updateNominee(nomineeId: number, input: NomineeWriteInput): Promise<AwardNomineeDto> {
    const { rows: [current] } = await pool.query<NomineeRow & { fk_id_event: number; nominee_source: AwardNomineeSource }>(
      `SELECT n.*, c.fk_id_event, c.nominee_source, 0::int AS live_votes
         FROM fnbrawards.tb_nominee n
         JOIN fnbrawards.tb_category c ON c.id_category = n.fk_id_category
        WHERE n.id_nominee = $1`,
      [nomineeId],
    );
    if (!current) throw new HttpError(404, 'Indicado não encontrado.');
    if (current.nominee_source === 'year_skins') throw new HttpError(409, AUTOMATIC_NOMINEES);

    const name = input.name !== undefined ? trimOrNull(input.name, 180) : current.name;
    if (!name) throw new HttpError(400, 'Informe o nome do indicado.');
    const slug = input.slug !== undefined ? slugify(input.slug, current.slug).slice(0, 120) : current.slug;
    const media = input.mediaType !== undefined || input.mediaUrl !== undefined || input.mediaCaption !== undefined
      ? normalizeMedia({
        mediaType: input.mediaType ?? current.media_type,
        mediaUrl: input.mediaUrl !== undefined ? input.mediaUrl : current.media_url,
        mediaCaption: input.mediaCaption !== undefined ? input.mediaCaption : current.media_caption,
      })
      : { mediaType: current.media_type, mediaUrl: current.media_url, mediaCaption: current.media_caption };

    await pool.query(
      `UPDATE fnbrawards.tb_nominee
          SET slug = $2,
              name = $3,
              detail = $4,
              group_label = $5,
              media_type = $6,
              media_url = $7,
              media_caption = $8,
              legacy_votes = $9,
              sort_order = $10,
              updated_at = CURRENT_TIMESTAMP
        WHERE id_nominee = $1`,
      [
        nomineeId,
        slug,
        name,
        input.detail !== undefined ? trimOrNull(input.detail, 300) : current.detail,
        input.groupLabel !== undefined ? trimOrNull(input.groupLabel, 100) : current.group_label,
        media.mediaType,
        media.mediaUrl,
        media.mediaCaption,
        input.legacyVotes !== undefined ? Math.max(0, Number(input.legacyVotes)) : current.legacy_votes,
        input.sortOrder !== undefined ? Number(input.sortOrder) : current.sort_order,
      ],
    );

    const detail = await loadEventDetail(pool, current.fk_id_event, true);
    const category = detail.categories.find((item) => item.id === current.fk_id_category)!;
    return category.nominees.find((item) => item.id === nomineeId)!;
  }

  async deleteNominee(nomineeId: number): Promise<void> {
    const { rows: [current] } = await pool.query<{ id_nominee: number; votes: number; nominee_source: AwardNomineeSource }>(
      `SELECT n.id_nominee, c.nominee_source,
              (SELECT COUNT(*)::int FROM fnbrawards.tb_vote v WHERE v.fk_id_nominee = n.id_nominee) AS votes
         FROM fnbrawards.tb_nominee n
         JOIN fnbrawards.tb_category c ON c.id_category = n.fk_id_category
        WHERE n.id_nominee = $1`,
      [nomineeId],
    );
    if (!current) throw new HttpError(404, 'Indicado não encontrado.');
    if (current.nominee_source === 'year_skins') throw new HttpError(409, AUTOMATIC_NOMINEES);
    if (current.votes > 0) {
      throw new HttpError(409, 'Este indicado já recebeu votos e não pode ser excluído.');
    }
    await pool.query(`DELETE FROM fnbrawards.tb_nominee WHERE id_nominee = $1`, [nomineeId]);
  }

  async listParticipants(eventId: number, options: { search?: string; page?: number; pageSize?: number } = {}) {
    const eventSummary = await loadEventSummary(pool, eventId);
    const page = Math.max(1, Number(options.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(options.pageSize ?? 25)));
    const search = (options.search ?? '').trim();
    const params: unknown[] = [eventId];
    let filter = '';
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      filter = `AND (LOWER(p.name) LIKE $2 OR LOWER(COALESCE(p.username, '')) LIKE $2 OR COALESCE(p.telegram_id::text, '') LIKE $2)`;
    }

    const { rows: [countRow] } = await pool.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total
         FROM fnbrawards.tb_ballot b
         JOIN iam.vw_user_profile p ON p.id_user = b.fk_id_user
        WHERE b.fk_id_event = $1 ${filter}`,
      params,
    );
    const total = Number(countRow?.total ?? 0);

    const { rows: ballots } = await pool.query<{
      id_ballot: number;
      id_user: string;
      name: string;
      username: string | null;
      telegram_id: string | null;
      avatar_url: string | null;
      submitted_at: Date;
      updated_at: Date;
      votes_count: number;
    }>(
      `SELECT b.id_ballot, p.id_user, p.name, p.username, p.telegram_id::text AS telegram_id, p.avatar_url,
              b.submitted_at, b.updated_at,
              (SELECT COUNT(*)::int FROM fnbrawards.tb_vote v WHERE v.fk_id_ballot = b.id_ballot) AS votes_count
         FROM fnbrawards.tb_ballot b
         JOIN iam.vw_user_profile p ON p.id_user = b.fk_id_user
        WHERE b.fk_id_event = $1 ${filter}
        ORDER BY b.submitted_at DESC, b.id_ballot DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pageSize, (page - 1) * pageSize],
    );

    const remappedVotes = await loadRemappedParticipantVotes(pool, eventId, Number(eventSummary.year));

    const ballotIds = ballots.map((b) => b.id_ballot);
    const votesByBallot = new Map<number, { categoryId: number; categoryTitle: string; choices: string[] }[]>();
    if (ballotIds.length) {
      const { rows: voteRows } = await pool.query<{
        id_vote: string;
        fk_id_ballot: number;
        id_category: number;
        category_title: string;
        nominee_name: string | null;
        other_text: string | null;
      }>(
        `SELECT v.id_vote::text AS id_vote, v.fk_id_ballot, c.id_category, c.title AS category_title, n.name AS nominee_name, v.other_text
           FROM fnbrawards.tb_vote v
           JOIN fnbrawards.tb_category c ON c.id_category = v.fk_id_category
           LEFT JOIN fnbrawards.tb_nominee n ON n.id_nominee = v.fk_id_nominee
          WHERE v.fk_id_ballot = ANY($1::int[])
          ORDER BY c.sort_order ASC, c.id_category ASC, v.id_vote ASC`,
        [ballotIds],
      );
      for (const row of voteRows) {
        const list = votesByBallot.get(row.fk_id_ballot) ?? [];
        let entry = list.find((item) => item.categoryId === row.id_category);
        if (!entry) {
          entry = { categoryId: row.id_category, categoryTitle: row.category_title, choices: [] };
          list.push(entry);
        }
        const displayedName = remappedVotes.get(row.id_vote) ?? row.nominee_name;
        entry.choices.push(displayedName ?? `Outro: ${row.other_text}`);
        votesByBallot.set(row.fk_id_ballot, list);
      }
    }

    return {
      data: ballots.map((row) => ({
        ballotId: row.id_ballot,
        userId: row.id_user,
        name: row.name,
        username: row.username,
        telegramId: row.telegram_id,
        avatarUrl: row.avatar_url,
        submittedAt: iso(row.submitted_at)!,
        updatedAt: iso(row.updated_at)!,
        votesCount: Number(row.votes_count),
        votes: votesByBallot.get(row.id_ballot) ?? [],
      })),
      pagination: {
        page,
        pageSize,
        total,
      },
    };
  }

  // ===========================================================================
  // SITE PÚBLICO E VOTAÇÃO (/fnbrawards/*)
  // ===========================================================================

  siteSettings() {
    const awardsSpecific = [
      process.env.AWARDS_TELEGRAM_CLIENT_ID,
      /^\d+(?=:)/.exec((process.env.AWARDS_BOT_TOKEN ?? '').trim())?.[0],
    ].map((value) => (value ?? '').trim()).find((value) => /^\d+$/.test(value));

    return {
      telegramBotId: awardsSpecific ?? configuredTelegramClientIds()[0] ?? null,
      googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || null,
      devLogin: process.env.NODE_ENV === 'development',
    };
  }

  async getActiveEvent() {
    // Prioridade: evento marcado como destaque (mesmo em rascunho não aparece se houver outro aberto;
    // mas se o único destaque for aberto/encerrado, ele é retornado; rascunhos ficam ocultos no site público).
    const { rows } = await pool.query<{ id_event: number }>(
      `SELECT id_event
         FROM fnbrawards.tb_event
        WHERE status <> 'draft'
        ORDER BY is_featured DESC,
                 CASE status WHEN 'open' THEN 0 WHEN 'closed' THEN 1 ELSE 2 END ASC,
                 year DESC,
                 id_event DESC
        LIMIT 1`,
    );
    if (!rows.length) return { event: null };
    const summary = await loadEventSummary(pool, rows[0].id_event);
    const includeVotes = summary.results_published;
    const detail = await loadEventDetail(pool, rows[0].id_event, includeVotes);
    return { event: this.toPublicEvent(detail, includeVotes) };
  }

  async listArchiveEvents() {
    const { rows } = await pool.query<EventSummaryRow>(
      `${EVENT_SUMMARY_SQL}
        WHERE e.status IN ('closed', 'archived') OR e.results_published = TRUE
        ORDER BY e.year DESC, e.id_event DESC`,
    );
    return rows.map((row) => {
      const summary = mapEventSummary(row);
      return {
        id: summary.id,
        slug: summary.slug,
        year: summary.year,
        title: summary.title,
        subtitle: summary.subtitle,
        status: summary.status,
        resultsPublished: summary.resultsPublished,
        coverImageUrl: summary.coverImageUrl,
        categoriesCount: summary.categoriesCount,
        nomineesCount: summary.nomineesCount,
        participantsCount: summary.participantsCount,
      };
    });
  }

  async getPublicEventBySlug(slug: string) {
    const { rows } = await pool.query<{ id_event: number }>(
      `SELECT id_event FROM fnbrawards.tb_event WHERE slug = $1 AND status <> 'draft'`,
      [slug],
    );
    if (!rows.length) throw new HttpError(404, 'Edição do FNBR Awards não encontrada.');
    const summary = await loadEventSummary(pool, rows[0].id_event);
    const includeVotes = summary.results_published;
    const detail = await loadEventDetail(pool, rows[0].id_event, includeVotes);
    return this.toPublicEvent(detail, includeVotes);
  }

  private toPublicEvent(detail: AwardEventDetailDto, includeVotes: boolean) {
    return {
      id: detail.id,
      slug: detail.slug,
      year: detail.year,
      title: detail.title,
      subtitle: detail.subtitle,
      description: detail.description,
      status: detail.status,
      votingState: detail.votingState,
      votingOpen: detail.votingOpen,
      resultsPublished: detail.resultsPublished,
      allowVoteEdit: detail.allowVoteEdit,
      requireTelegram: detail.requireTelegram,
      votingStartsAt: detail.votingStartsAt,
      votingEndsAt: detail.votingEndsAt,
      coverImageUrl: detail.coverImageUrl,
      sourceNote: detail.sourceNote,
      participantsCount: includeVotes ? detail.participantsCount : detail.liveParticipantsCount,
      categories: detail.categories.map((category) => ({
        id: category.id,
        slug: category.slug,
        title: category.title,
        shortTitle: category.shortTitle,
        description: category.description,
        iconIndex: category.iconIndex,
        selectionMode: category.selectionMode,
        maxSelections: category.maxSelections,
        allowOther: category.allowOther,
        otherLabel: category.otherLabel,
        nomineeSource: category.nomineeSource,
        media: category.media,
        sortOrder: category.sortOrder,
        totalVotes: includeVotes ? category.totalVotes : null,
        nominees: category.nominees.map((nominee) => ({
          id: nominee.id,
          slug: nominee.slug,
          name: nominee.name,
          detail: nominee.detail,
          groupLabel: nominee.groupLabel,
          media: nominee.media,
          season: nominee.season,
          sortOrder: nominee.sortOrder,
          votes: includeVotes ? nominee.totalVotes : null,
          percentage: includeVotes ? nominee.percentage : null,
          isWinner: includeVotes ? nominee.isWinner : false,
        })),
        otherResponses: includeVotes ? category.otherResponses : [],
      })),
    };
  }

  async getVoterProfile(userId: string) {
    const { rows: [profile] } = await pool.query<{
      id_user: string;
      name: string;
      username: string | null;
      avatar_url: string | null;
      telegram_id: string | null;
    }>(
      `SELECT id_user, name, username, avatar_url, telegram_id::text AS telegram_id
         FROM iam.vw_user_profile
        WHERE id_user = $1 AND status = 'active'`,
      [userId],
    );
    if (!profile) throw new HttpError(404, 'Conta não encontrada.');
    return {
      id: profile.id_user,
      name: profile.name,
      username: profile.username,
      avatarUrl: profile.avatar_url,
      hasTelegram: Boolean(profile.telegram_id),
    };
  }

  async getMyBallot(eventId: number, userId: string) {
    const event = await loadEventSummary(pool, eventId);
    const { votingOpen } = computeVotingState(event);
    const { rows: [ballot] } = await pool.query<{
      id_ballot: number;
      submitted_at: Date;
      updated_at: Date;
    }>(
      `SELECT id_ballot, submitted_at, updated_at
         FROM fnbrawards.tb_ballot
        WHERE fk_id_event = $1 AND fk_id_user = $2`,
      [eventId, userId],
    );
    if (!ballot) {
      return {
        eventId,
        submitted: false,
        submittedAt: null,
        updatedAt: null,
        canEdit: votingOpen,
        selections: {},
        otherResponses: {},
      };
    }

    const { rows: votes } = await pool.query<{
      category_slug: string;
      nominee_slug: string | null;
      other_text: string | null;
    }>(
      `SELECT c.slug AS category_slug, n.slug AS nominee_slug, v.other_text
         FROM fnbrawards.tb_vote v
         JOIN fnbrawards.tb_category c ON c.id_category = v.fk_id_category
         LEFT JOIN fnbrawards.tb_nominee n ON n.id_nominee = v.fk_id_nominee
        WHERE v.fk_id_ballot = $1
        ORDER BY c.sort_order ASC, v.id_vote ASC`,
      [ballot.id_ballot],
    );

    const selections: Record<string, string[]> = {};
    const otherResponses: Record<string, string> = {};
    for (const vote of votes) {
      selections[vote.category_slug] ??= [];
      if (vote.nominee_slug) {
        selections[vote.category_slug].push(vote.nominee_slug);
      } else if (vote.other_text) {
        selections[vote.category_slug].push('other');
        otherResponses[vote.category_slug] = vote.other_text;
      }
    }

    return {
      eventId,
      submitted: true,
      submittedAt: iso(ballot.submitted_at),
      updatedAt: iso(ballot.updated_at),
      canEdit: votingOpen && event.allow_vote_edit,
      selections,
      otherResponses,
    };
  }

  /** `once`: a cédula não pode ser trocada, mesmo que o evento permita (o bot só envia uma vez). */
  async submitBallot(eventId: number, userId: string, payload: BallotSubmissionInput, options: { once?: boolean } = {}) {
    return transaction(async (client) => {
      const event = await loadEventSummary(client, eventId);
      const { votingOpen, votingState } = computeVotingState(event);
      if (!votingOpen) {
        const message = votingState === 'upcoming'
          ? 'A votação ainda não começou.'
          : votingState === 'draft'
            ? 'Este evento ainda está em preparação.'
            : 'A votação para este evento já foi encerrada.';
        throw new HttpError(409, message);
      }

      if (event.require_telegram) {
        const { rows: tg } = await client.query(
          `SELECT 1 FROM iam.tb_user_identity WHERE fk_id_user = $1 AND provider = 'telegram'`,
          [userId],
        );
        if (!tg.length) {
          throw new HttpError(403, 'Esta votação exige uma conta vinculada ao Telegram.');
        }
      }

      const { rows: existingBallots } = await client.query<{ id_ballot: number }>(
        `SELECT id_ballot FROM fnbrawards.tb_ballot WHERE fk_id_event = $1 AND fk_id_user = $2 FOR UPDATE`,
        [eventId, userId],
      );
      const existingBallot = existingBallots[0] ?? null;
      if (existingBallot && (options.once || !event.allow_vote_edit)) {
        throw new HttpError(409, 'Seu voto neste evento já foi registrado e não pode ser alterado.');
      }

      const { rows: categories } = await client.query<CategoryRow>(
        `SELECT * FROM fnbrawards.tb_category WHERE fk_id_event = $1 ORDER BY sort_order ASC, id_category ASC`,
        [eventId],
      );
      if (!categories.length) {
        throw new HttpError(409, 'Este evento ainda não possui categorias configuradas.');
      }

      const { rows: nominees } = await client.query<{ id_nominee: number; fk_id_category: number; slug: string }>(
        `SELECT n.id_nominee, n.fk_id_category, n.slug
           FROM fnbrawards.tb_nominee n
           JOIN fnbrawards.tb_category c ON c.id_category = n.fk_id_category
          WHERE c.fk_id_event = $1`,
        [eventId],
      );

      const nomineesByCategory = new Map<number, Map<string, number>>();
      for (const n of nominees) {
        const map = nomineesByCategory.get(n.fk_id_category) ?? new Map<string, number>();
        map.set(n.slug, n.id_nominee);
        nomineesByCategory.set(n.fk_id_category, map);
      }

      const selectionsInput = payload?.selections ?? {};
      const otherInput = payload?.otherResponses ?? {};

      // Valida todas as categorias antes de gravar qualquer voto.
      const preparedVotes: Array<{ categoryId: number; nomineeId: number | null; otherText: string | null }> = [];
      const normalizedSelections: Record<string, string[]> = {};
      const normalizedOthers: Record<string, string> = {};

      for (const category of categories) {
        const rawPicks = selectionsInput[category.slug];
        if (!Array.isArray(rawPicks)) {
          throw new HttpError(400, `Selecione ao menos uma opção em "${category.title}".`);
        }
        const uniquePicks = [...new Set(rawPicks.map((item) => String(item).trim()).filter(Boolean))];
        if (uniquePicks.length === 0) {
          throw new HttpError(400, `Selecione ao menos uma opção em "${category.title}".`);
        }
        if (category.selection_mode === 'single' && uniquePicks.length > 1) {
          throw new HttpError(400, `A categoria "${category.title}" permite apenas uma escolha.`);
        }
        if (category.selection_mode === 'multiple' && category.max_selections && uniquePicks.length > category.max_selections) {
          throw new HttpError(400, `A categoria "${category.title}" permite no máximo ${category.max_selections} escolhas.`);
        }

        const validNominees = nomineesByCategory.get(category.id_category) ?? new Map<string, number>();
        normalizedSelections[category.slug] = [];

        for (const pick of uniquePicks) {
          if (pick === 'other') {
            if (!category.allow_other) {
              throw new HttpError(400, `A categoria "${category.title}" não aceita a opção "Outro".`);
            }
            const text = trimOrNull(otherInput[category.slug], 150);
            if (!text) {
              throw new HttpError(400, `Preencha o campo "Outro" em "${category.title}".`);
            }
            preparedVotes.push({ categoryId: category.id_category, nomineeId: null, otherText: text });
            normalizedSelections[category.slug].push('other');
            normalizedOthers[category.slug] = text;
          } else {
            const nomineeId = validNominees.get(pick);
            if (!nomineeId) {
              throw new HttpError(400, `Indicado inválido em "${category.title}".`);
            }
            preparedVotes.push({ categoryId: category.id_category, nomineeId, otherText: null });
            normalizedSelections[category.slug].push(pick);
          }
        }
      }

      let ballotId: number;
      let submittedAt: Date;
      let updatedAt: Date;

      if (existingBallot) {
        const { rows: [updated] } = await client.query<{ id_ballot: number; submitted_at: Date; updated_at: Date }>(
          `UPDATE fnbrawards.tb_ballot SET updated_at = CURRENT_TIMESTAMP WHERE id_ballot = $1
           RETURNING id_ballot, submitted_at, updated_at`,
          [existingBallot.id_ballot],
        );
        ballotId = updated.id_ballot;
        submittedAt = updated.submitted_at;
        updatedAt = updated.updated_at;
        await client.query(`DELETE FROM fnbrawards.tb_vote WHERE fk_id_ballot = $1`, [ballotId]);
      } else {
        const { rows: [inserted] } = await client.query<{ id_ballot: number; submitted_at: Date; updated_at: Date }>(
          `INSERT INTO fnbrawards.tb_ballot (fk_id_event, fk_id_user) VALUES ($1, $2)
           ON CONFLICT (fk_id_event, fk_id_user) DO NOTHING
           RETURNING id_ballot, submitted_at, updated_at`,
          [eventId, userId],
        );
        // Outro envio da mesma pessoa terminou primeiro (dois toques seguidos, ou site e bot juntos).
        if (!inserted) throw new HttpError(409, 'Seu voto neste evento já foi registrado e não pode ser alterado.');
        ballotId = inserted.id_ballot;
        submittedAt = inserted.submitted_at;
        updatedAt = inserted.updated_at;
      }

      for (const vote of preparedVotes) {
        await client.query(
          `INSERT INTO fnbrawards.tb_vote (fk_id_ballot, fk_id_event, fk_id_category, fk_id_nominee, other_text)
           VALUES ($1, $2, $3, $4, $5)`,
          [ballotId, eventId, vote.categoryId, vote.nomineeId, vote.otherText],
        );
      }

      return {
        eventId,
        submitted: true,
        submittedAt: iso(submittedAt),
        updatedAt: iso(updatedAt),
        canEdit: event.allow_vote_edit,
        selections: normalizedSelections,
        otherResponses: normalizedOthers,
      };
    });
  }
}

export const awardsService = new AwardsService();
