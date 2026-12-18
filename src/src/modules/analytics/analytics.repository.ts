import { pool } from '../../infra/database/postgres.config';

export type HomeAvailability = 'available' | 'unavailable';
export type HomeEventType = 'container_interaction' | 'treasure_event' | 'prize_handler_grant';

export interface AnalyticsHomeMetric {
  value: number | null;
  availability: HomeAvailability;
  metric: string;
  description: string;
  reason?: string | null;
}

export interface AnalyticsHomeRankingItem {
  position: number;
  player_id: number;
  display_name: string | null;
  value: number;
}

export interface AnalyticsHomeActivity {
  id: string;
  event_type: HomeEventType;
  player_id: number | null;
  player_name: string | null;
  match_id: number;
  observed_value: string | null;
  received_at: string;
  event_time_seconds: number | null;
  description: string;
}

export interface AnalyticsHome {
  indicators: {
    chests: AnalyticsHomeMetric;
    players: AnalyticsHomeMetric;
    treasures: AnalyticsHomeMetric;
    tokens: AnalyticsHomeMetric;
  };
  ranking: {
    availability: HomeAvailability;
    metric: 'container_interactions';
    description: string;
    items: AnalyticsHomeRankingItem[];
  };
  hall_of_fame: {
    availability: 'unavailable';
    metric: 'token_holders';
    description: string;
    reason: string;
    items: [];
  };
  recent_activity: AnalyticsHomeActivity[];
}

interface HomeCounts {
  players: string;
  treasure_events: string;
}

interface RankingRow {
  player_id: string;
  display_name: string | null;
  value: string;
}

interface ActivityRow {
  id: string;
  event_type: HomeEventType;
  player_id: string | null;
  player_name: string | null;
  match_id: string;
  observed_value: string | null;
  received_at: Date | string;
  event_time_seconds: number | null;
  description: string;
}

export interface ScreenTotals {
  identified_players: number;
  matches_recorded: number;
  container_interactions_observed: number;
  treasure_events_observed: number;
}

export interface ScreenPlayer {
  position: number;
  player_id: number;
  display_name: string | null;
  matches_played: number;
  container_interactions_observed: number;
  treasure_events_observed: number;
}

export type ScreenPlayerSort = 'matches_played' | 'container_interactions_observed' | 'treasure_events_observed';

export interface PlayerAnalyticsFilters {
  from: string | null;
  to: string | null;
  playlist: string | null;
  mapInfo: string | null;
  parseMode: string | null;
}

export interface PlayerAnalyticsSummary {
  player_id: number;
  epic_id: string | null;
  display_name: string | null;
  matches_played: number;
  wins: number | null;
  kills: number | null;
  team_kills: number | null;
  average_placement: number | null;
  container_interactions_observed: number;
  classified_container_interactions: number;
  unclassified_container_interactions: number;
  ammo_boxes_observed: number;
  food_boxes_observed: number;
  other_containers_observed: number;
  destroyed_containers_observed: number;
  treasure_events_observed: number;
  average_interactions_per_covered_match: number | null;
  average_chests_per_covered_match: number | null;
  record_interactions_in_match: number | null;
  record_chests_in_match: number | null;
  matches_with_container_coverage: number;
  first_match_at: string | null;
  last_match_at: string | null;
  container_categories: Array<{ category: string; observed_interactions: number; percentage: number }>;
  playlists: Array<Record<string, unknown>>;
  daily_history: Array<Record<string, unknown>>;
}

export interface PlayerAnalyticsHistoryItem {
  match_id: number;
  match_player_id: number;
  match_start_at: string | null;
  playlist: string | null;
  map_info: string | null;
  placement: number | null;
  kills: number | null;
  team_kills: number | null;
  total_players: number | null;
  container_interactions_observed: number;
  classified_container_interactions: number;
  destroyed_containers_observed: number;
  treasure_events_observed: number;
  container_data_covered: boolean;
  container_categories: Array<{ category: string; observed_interactions: number; percentage: number }>;
}

export interface PlayerTeammate {
  player_id: number;
  epic_id: string | null;
  display_name: string | null;
  matches_together: number;
  last_shared_match_at: string | null;
  shared_matches: Array<{ match_id: number; match_start_at: string | null; playlist: string | null }>;
}

export interface PlayerTreasureEvent {
  id: number;
  match_id: number;
  match_start_at: string | null;
  playlist: string | null;
  prize_id: string | null;
  source_container: string | null;
  time_seconds: number | null;
  player_name: string | null;
  classification: 'unclassified';
  player_attribution: 'direct';
}

const CHEST_UNAVAILABLE_REASON =
  'Recorded container interactions do not prove that a chest was opened.';
const TOKEN_UNAVAILABLE_REASON =
  'The parser records prize IDs and prize-handler grants without a documented token classification.';

export class AnalyticsRepository {
  async getPlayerSummary(
    playerId: number,
    filters: PlayerAnalyticsFilters,
  ): Promise<PlayerAnalyticsSummary | null> {
    const values = playerFilterValues(playerId, filters);
    const result = await pool.query<Record<string, unknown>>(
      `${PLAYER_MATCH_CTES}
       , containers_by_match AS (
         SELECT participant.match_id,
                COUNT(*)::text AS observed,
                COUNT(*) FILTER (WHERE interaction.container_category IS NOT NULL
                  AND interaction.container_category <> 'unclassified')::text AS classified,
                COUNT(*) FILTER (WHERE interaction.container_category IN (
                  'standard_chest', 'buried_chest', 'rare_chest', 'relic_chest', 'spirit_chest'
                ))::text AS chests,
                COUNT(*) FILTER (WHERE interaction.container_category = 'ammo_box')::text AS ammo_boxes,
                COUNT(*) FILTER (WHERE interaction.container_category = 'food_box')::text AS food_boxes,
                COUNT(*) FILTER (WHERE interaction.container_category = 'other_container')::text AS other_containers,
                COUNT(*) FILTER (WHERE interaction.destroyed IS TRUE)::text AS destroyed
         FROM fortnite_replay.match_player AS participant
         JOIN target_matches AS target ON target.match_id = participant.match_id
           AND participant.player_identity_id = $1
         JOIN fortnite_replay.container_interaction AS interaction
           ON interaction.match_id = participant.match_id
          AND interaction.searching_player_replay_id = participant.replay_player_id
         GROUP BY participant.match_id
       ), treasures_by_match AS (
         SELECT event.match_id, COUNT(*)::text AS observed
         FROM fortnite_replay.treasure_event AS event
         JOIN fortnite_replay.match_player AS participant
           ON participant.match_id = event.match_id
          AND participant.player_identity_id = $1
          AND participant.replay_player_id = event.player_replay_id
         JOIN target_matches AS target ON target.match_id = event.match_id
         GROUP BY event.match_id
       ), per_match AS (
         SELECT target.*,
                COALESCE(containers.observed::bigint, 0) AS interactions,
                COALESCE(containers.classified::bigint, 0) AS classified,
                COALESCE(containers.chests::bigint, 0) AS chests,
                COALESCE(containers.ammo_boxes::bigint, 0) AS ammo_boxes,
                COALESCE(containers.food_boxes::bigint, 0) AS food_boxes,
                COALESCE(containers.other_containers::bigint, 0) AS other_containers,
                COALESCE(containers.destroyed::bigint, 0) AS destroyed,
                COALESCE(treasures.observed::bigint, 0) AS treasures
         FROM target_matches AS target
         LEFT JOIN containers_by_match AS containers ON containers.match_id = target.match_id
         LEFT JOIN treasures_by_match AS treasures ON treasures.match_id = target.match_id
       ), category_summary AS (
         SELECT COALESCE(interaction.container_category, 'unclassified') AS category,
                COUNT(*)::text AS observed_interactions
         FROM fortnite_replay.container_interaction AS interaction
         JOIN fortnite_replay.match_player AS participant
           ON participant.match_id = interaction.match_id
          AND participant.player_identity_id = $1
          AND participant.replay_player_id = interaction.searching_player_replay_id
         JOIN target_matches AS target ON target.match_id = interaction.match_id
         GROUP BY COALESCE(interaction.container_category, 'unclassified')
       ), category_percentages AS (
         SELECT category, observed_interactions,
                ROUND(observed_interactions::numeric * 100
                  / NULLIF(SUM(observed_interactions::numeric) OVER (), 0), 2) AS percentage
         FROM category_summary
       ), playlist_summary AS (
         SELECT playlist,
                COUNT(*)::text AS matches_played,
                SUM(interactions)::text AS interactions_observed,
                SUM(chests)::text AS chests_observed,
                COUNT(*) FILTER (WHERE container_data_covered)::text AS covered_matches,
                CASE WHEN COUNT(*) FILTER (WHERE container_data_covered) = 0 THEN NULL
                  ELSE (SUM(interactions) FILTER (WHERE container_data_covered)::numeric
                    / COUNT(*) FILTER (WHERE container_data_covered))::text END AS average_interactions,
                CASE WHEN COUNT(*) FILTER (WHERE container_data_covered) = 0 THEN NULL
                  ELSE (SUM(chests) FILTER (WHERE container_data_covered)::numeric
                    / COUNT(*) FILTER (WHERE container_data_covered))::text END AS average_chests,
                MAX(interactions) FILTER (WHERE container_data_covered)::text AS record_interactions,
                MAX(chests) FILTER (WHERE container_data_covered)::text AS record_chests,
                CASE WHEN COUNT(placement) = 0 THEN NULL
                  ELSE COUNT(*) FILTER (WHERE placement = 1)::text END AS wins,
                (SELECT jsonb_agg(jsonb_build_object('placement', placement, 'matches', matches)
                                  ORDER BY placement)
                 FROM (SELECT placement, COUNT(*)::text AS matches
                       FROM per_match AS placement_rows
                       WHERE placement_rows.playlist IS NOT DISTINCT FROM grouped.playlist
                         AND placement IS NOT NULL
                       GROUP BY placement) AS placements) AS placement_distribution
         FROM per_match AS grouped
         GROUP BY playlist
       ), daily_summary AS (
         SELECT (match_start_at AT TIME ZONE 'UTC')::date AS match_day,
                COUNT(*)::text AS matches_played,
                COUNT(*) FILTER (WHERE container_data_covered)::text AS covered_matches,
                CASE WHEN COUNT(*) FILTER (WHERE container_data_covered) = 0 THEN NULL
                  ELSE SUM(interactions) FILTER (WHERE container_data_covered)::text END AS interactions_observed,
                CASE WHEN COUNT(*) FILTER (WHERE container_data_covered) = 0 THEN NULL
                  ELSE SUM(chests) FILTER (WHERE container_data_covered)::text END AS chests_observed,
                SUM(treasures)::text AS treasure_events_observed
         FROM per_match
         WHERE match_start_at IS NOT NULL
         GROUP BY (match_start_at AT TIME ZONE 'UTC')::date
       )
       SELECT identity.id::text AS player_id, identity.epic_id, identity.latest_player_name AS display_name,
              COUNT(per_match.match_id)::text AS matches_played,
              CASE WHEN COUNT(per_match.placement) = 0 THEN NULL
                   ELSE COUNT(*) FILTER (WHERE per_match.placement = 1)::text END AS wins,
              SUM(per_match.kills)::text AS kills,
              SUM(per_match.team_kills)::text AS team_kills,
              AVG(per_match.placement)::text AS average_placement,
              COALESCE(SUM(per_match.interactions), 0)::text AS interactions,
              COALESCE(SUM(per_match.classified), 0)::text AS classified,
              COALESCE(SUM(per_match.interactions - per_match.classified), 0)::text AS unclassified,
              COALESCE(SUM(per_match.ammo_boxes), 0)::text AS ammo_boxes,
              COALESCE(SUM(per_match.food_boxes), 0)::text AS food_boxes,
              COALESCE(SUM(per_match.other_containers), 0)::text AS other_containers,
              COALESCE(SUM(per_match.destroyed), 0)::text AS destroyed,
              COALESCE(SUM(per_match.treasures), 0)::text AS treasures,
              COUNT(*) FILTER (WHERE per_match.container_data_covered)::text AS covered_matches,
              CASE WHEN COUNT(*) FILTER (WHERE per_match.container_data_covered) = 0 THEN NULL
                ELSE (SUM(per_match.interactions) FILTER (WHERE per_match.container_data_covered)::numeric
                  / COUNT(*) FILTER (WHERE per_match.container_data_covered))::text END AS average_interactions,
              CASE WHEN COUNT(*) FILTER (WHERE per_match.container_data_covered) = 0 THEN NULL
                ELSE (SUM(per_match.chests) FILTER (WHERE per_match.container_data_covered)::numeric
                  / COUNT(*) FILTER (WHERE per_match.container_data_covered))::text END AS average_chests,
              MAX(per_match.interactions) FILTER (WHERE per_match.container_data_covered)::text AS record_interactions,
              MAX(per_match.chests) FILTER (WHERE per_match.container_data_covered)::text AS record_chests,
              MIN(per_match.match_start_at) AS first_match_at,
              MAX(per_match.match_start_at) AS last_match_at,
              COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'category', category, 'observed_interactions', observed_interactions,
                'percentage', percentage
              ) ORDER BY category) FROM category_percentages), '[]'::jsonb) AS categories,
              COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'playlist', playlist, 'matches_played', matches_played,
                'interactions_observed', interactions_observed, 'chests_observed', chests_observed,
                'matches_with_container_coverage', covered_matches,
                'average_interactions_per_covered_match', average_interactions,
                'average_chests_per_covered_match', average_chests,
                'record_interactions_in_match', record_interactions,
                'record_chests_in_match', record_chests, 'wins', wins,
                'placement_distribution', COALESCE(placement_distribution, '[]'::jsonb)
              ) ORDER BY matches_played::bigint DESC, playlist NULLS LAST)
              FROM playlist_summary), '[]'::jsonb) AS playlists,
              COALESCE((SELECT jsonb_agg(jsonb_build_object(
                'date', match_day::text, 'matches_played', matches_played,
                'matches_with_container_coverage', covered_matches,
                'container_interactions_observed', interactions_observed,
                'chests_observed', chests_observed,
                'treasure_events_observed', treasure_events_observed
              ) ORDER BY match_day) FROM daily_summary), '[]'::jsonb) AS daily_history
       FROM fortnite_replay.player_identity AS identity
       LEFT JOIN per_match ON true
       WHERE identity.id = $1 AND identity.bot_id IS NULL
         AND (identity.epic_id IS NOT NULL OR identity.platform_unique_net_id IS NOT NULL)
       GROUP BY identity.id`,
      values,
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      player_id: safeCount(String(row.player_id), 'player id'),
      epic_id: row.epic_id == null ? null : String(row.epic_id),
      display_name: row.display_name == null ? null : String(row.display_name),
      matches_played: safeCount(String(row.matches_played), 'match count'),
      wins: nullableCount(row.wins, 'wins'),
      kills: nullableCount(row.kills, 'kills'),
      team_kills: nullableCount(row.team_kills, 'team kills'),
      average_placement: nullableNumberValue(row.average_placement, 'average placement'),
      container_interactions_observed: safeCount(String(row.interactions), 'interaction count'),
      classified_container_interactions: safeCount(String(row.classified), 'classified interaction count'),
      unclassified_container_interactions: safeCount(String(row.unclassified), 'unclassified interaction count'),
      ammo_boxes_observed: safeCount(String(row.ammo_boxes), 'ammo box interaction count'),
      food_boxes_observed: safeCount(String(row.food_boxes), 'food box interaction count'),
      other_containers_observed: safeCount(String(row.other_containers), 'other container interaction count'),
      destroyed_containers_observed: safeCount(String(row.destroyed), 'destroyed interaction count'),
      treasure_events_observed: safeCount(String(row.treasures), 'treasure event count'),
      average_interactions_per_covered_match: nullableNumberValue(row.average_interactions, 'average interaction count'),
      average_chests_per_covered_match: nullableNumberValue(row.average_chests, 'average chest interaction count'),
      record_interactions_in_match: nullableCount(row.record_interactions, 'interaction record'),
      record_chests_in_match: nullableCount(row.record_chests, 'chest interaction record'),
      matches_with_container_coverage: safeCount(String(row.covered_matches), 'covered match count'),
      first_match_at: row.first_match_at == null ? null : timestamp(row.first_match_at as Date | string),
      last_match_at: row.last_match_at == null ? null : timestamp(row.last_match_at as Date | string),
      container_categories: mapJsonArray(row.categories).map((category) => ({
        category: String(category.category),
        observed_interactions: safeCount(String(category.observed_interactions), 'category interaction count'),
        percentage: nullableNumberValue(category.percentage, 'category percentage') ?? 0,
      })),
      playlists: mapJsonArray(row.playlists).map(mapJsonNumbers),
      daily_history: mapJsonArray(row.daily_history).map(mapJsonNumbers),
    };
  }

  async getPlayerHistory(
    playerId: number,
    filters: PlayerAnalyticsFilters,
    page: number,
    pageSize: number,
    sortOrder: 'asc' | 'desc',
  ): Promise<{ items: PlayerAnalyticsHistoryItem[]; total: number; found: boolean }> {
    const values = playerFilterValues(playerId, filters);
    const order = sortOrder === 'asc' ? 'ASC' : 'DESC';
    const [countResult, result] = await Promise.all([
      pool.query<{ total: string; player_exists: boolean }>(
        `WITH target_matches AS (
          SELECT DISTINCT match.id
          FROM fortnite_replay.game_match AS match
          JOIN fortnite_replay.match_player AS participant ON participant.match_id = match.id
          WHERE participant.player_identity_id = $1
            AND match.utc_time_started_match >= COALESCE($2::timestamptz, '-infinity'::timestamptz)
            AND match.utc_time_started_match < COALESCE($3::timestamptz, 'infinity'::timestamptz)
            AND ($4::text IS NULL OR match.current_playlist = $4)
            AND ($5::text IS NULL OR match.map_info = $5)
            AND ($6::text IS NULL OR $6 = (
              SELECT attempt.parse_mode
              FROM fortnite_replay.match_processing_attempt AS link
              JOIN fortnite_replay.processing_attempt AS attempt ON attempt.id = link.processing_attempt_id
              WHERE link.match_id = match.id
              ORDER BY attempt.received_at DESC, attempt.id DESC
              LIMIT 1
            ))
        )
        SELECT COUNT(*)::text AS total,
               EXISTS (SELECT 1 FROM fortnite_replay.player_identity AS identity
                       WHERE identity.id = $1 AND identity.bot_id IS NULL
                         AND (identity.epic_id IS NOT NULL OR identity.platform_unique_net_id IS NOT NULL))
                 AS player_exists
        FROM target_matches`,
        values,
      ),
      pool.query<Record<string, unknown>>(
        `${PLAYER_MATCH_CTES}
         , player_containers AS (
           SELECT participant.match_id,
                  COUNT(*)::text AS observed,
                  COUNT(*) FILTER (WHERE interaction.container_category IS NOT NULL
                    AND interaction.container_category <> 'unclassified')::text AS classified,
                  COUNT(*) FILTER (WHERE interaction.destroyed IS TRUE)::text AS destroyed
           FROM fortnite_replay.match_player AS participant
           JOIN target_matches AS target ON target.match_id = participant.match_id
             AND participant.player_identity_id = $1
           JOIN fortnite_replay.container_interaction AS interaction
             ON interaction.match_id = participant.match_id
            AND interaction.searching_player_replay_id = participant.replay_player_id
           GROUP BY participant.match_id
         ), player_treasures AS (
           SELECT event.match_id, COUNT(*)::text AS observed
           FROM fortnite_replay.treasure_event AS event
           JOIN fortnite_replay.match_player AS participant
             ON participant.match_id = event.match_id
            AND participant.player_identity_id = $1
            AND participant.replay_player_id = event.player_replay_id
           JOIN target_matches AS target ON target.match_id = event.match_id
           GROUP BY event.match_id
         ), player_container_category_counts AS (
           SELECT participant.match_id,
                  COALESCE(interaction.container_category, 'unclassified') AS category,
                  COUNT(*)::text AS observed_interactions
           FROM fortnite_replay.match_player AS participant
           JOIN target_matches AS target ON target.match_id = participant.match_id
             AND participant.player_identity_id = $1
           JOIN fortnite_replay.container_interaction AS interaction
             ON interaction.match_id = participant.match_id
            AND interaction.searching_player_replay_id = participant.replay_player_id
           GROUP BY participant.match_id, COALESCE(interaction.container_category, 'unclassified')
         ), player_container_category_percentages AS (
           SELECT match_id, category, observed_interactions,
                  ROUND(observed_interactions::numeric * 100
                    / NULLIF(SUM(observed_interactions::numeric) OVER (PARTITION BY match_id), 0), 2)
                    AS percentage
           FROM player_container_category_counts
         ), player_container_categories AS (
           SELECT match_id, jsonb_agg(jsonb_build_object(
             'category', category,
             'observed_interactions', observed_interactions,
             'percentage', percentage
           ) ORDER BY category) AS categories
           FROM player_container_category_percentages
           GROUP BY match_id
         )
         SELECT target.match_id::text AS match_id, target.match_player_id::text AS match_player_id,
                target.match_start_at, target.playlist, target.map_info, target.placement::text AS placement,
                target.kills::text AS kills, target.team_kills::text AS team_kills,
                COALESCE(NULLIF((
                  SELECT COUNT(*) FROM fortnite_replay.match_player AS participant_count
                  WHERE participant_count.match_id = target.match_id
                ), 0), target.max_players)::text AS total_players,
                COALESCE(containers.observed, '0') AS interactions,
                COALESCE(containers.classified, '0') AS classified,
                COALESCE(containers.destroyed, '0') AS destroyed,
                COALESCE(treasures.observed, '0') AS treasures,
                target.container_data_covered,
                COALESCE(categories.categories, '[]'::jsonb) AS categories
         FROM target_matches AS target
         LEFT JOIN player_containers AS containers ON containers.match_id = target.match_id
         LEFT JOIN player_treasures AS treasures ON treasures.match_id = target.match_id
         LEFT JOIN player_container_categories AS categories ON categories.match_id = target.match_id
         ORDER BY target.match_start_at ${order} NULLS LAST, target.match_id ${order}
         LIMIT $7 OFFSET $8`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
    ]);
    if (countResult.rows[0]?.player_exists !== true) return { items: [], total: 0, found: false };
    return {
      total: safeCount(countResult.rows[0]?.total ?? '0', 'history total'),
      found: true,
      items: result.rows.map((row) => ({
        match_id: safeCount(String(row.match_id), 'match id'),
        match_player_id: safeCount(String(row.match_player_id), 'match player id'),
        match_start_at: row.match_start_at == null ? null : timestamp(row.match_start_at as Date | string),
        playlist: row.playlist == null ? null : String(row.playlist),
        map_info: row.map_info == null ? null : String(row.map_info),
        placement: nullableCount(row.placement, 'placement'),
        kills: nullableCount(row.kills, 'kills'),
        team_kills: nullableCount(row.team_kills, 'team kills'),
        total_players: nullableCount(row.total_players, 'total players'),
        container_interactions_observed: safeCount(String(row.interactions), 'interaction count'),
        classified_container_interactions: safeCount(String(row.classified), 'classified interaction count'),
        destroyed_containers_observed: safeCount(String(row.destroyed), 'destroyed interaction count'),
        treasure_events_observed: safeCount(String(row.treasures), 'treasure event count'),
        container_data_covered: row.container_data_covered === true,
        container_categories: mapJsonArray(row.categories).map((category) => ({
          category: String(category.category),
          observed_interactions: safeCount(String(category.observed_interactions), 'category interaction count'),
          percentage: nullableNumberValue(category.percentage, 'category percentage') ?? 0,
        })),
      })),
    };
  }

  async getPlayerTeammates(
    playerId: number,
    filters: PlayerAnalyticsFilters,
    page: number,
    pageSize: number,
  ): Promise<{ items: PlayerTeammate[]; total: number; found: boolean }> {
    const values = playerFilterValues(playerId, filters);
    const [countResult, result] = await Promise.all([
      pool.query<{ total: string; player_exists: boolean }>(
        `${PLAYER_MATCH_CTES}
         , shared AS (
           SELECT DISTINCT target.match_id, teammate_identity.id AS teammate_id
           FROM target_matches AS target
           JOIN fortnite_replay.match_player AS teammate
             ON teammate.match_id = target.match_id
            AND target.team_index IS NOT NULL
            AND teammate.team_index = target.team_index
            AND teammate.id <> target.match_player_id
           JOIN fortnite_replay.player_identity AS teammate_identity
             ON teammate_identity.id = teammate.player_identity_id
            AND teammate_identity.id <> $1
            AND teammate_identity.bot_id IS NULL
            AND (teammate_identity.epic_id IS NOT NULL
              OR teammate_identity.platform_unique_net_id IS NOT NULL)
         )
         SELECT COUNT(DISTINCT teammate_id)::text AS total,
                EXISTS (SELECT 1 FROM fortnite_replay.player_identity AS identity
                        WHERE identity.id = $1 AND identity.bot_id IS NULL
                          AND (identity.epic_id IS NOT NULL OR identity.platform_unique_net_id IS NOT NULL))
                  AS player_exists
         FROM shared`,
        values,
      ),
      pool.query<Record<string, unknown>>(
        `${PLAYER_MATCH_CTES}
         , shared_matches AS (
           SELECT DISTINCT target.match_id, target.match_start_at, target.playlist,
                  teammate_identity.id AS teammate_id
           FROM target_matches AS target
           JOIN fortnite_replay.match_player AS teammate
             ON teammate.match_id = target.match_id
            AND target.team_index IS NOT NULL
            AND teammate.team_index = target.team_index
            AND teammate.id <> target.match_player_id
           JOIN fortnite_replay.player_identity AS teammate_identity
             ON teammate_identity.id = teammate.player_identity_id
            AND teammate_identity.id <> $1
            AND teammate_identity.bot_id IS NULL
            AND (teammate_identity.epic_id IS NOT NULL
              OR teammate_identity.platform_unique_net_id IS NOT NULL)
         ), teammate_summary AS (
           SELECT teammate_id, COUNT(*)::text AS matches_together,
                  MAX(match_start_at) AS last_shared_match_at
           FROM shared_matches
           GROUP BY teammate_id
         ), teammate_recent_matches AS (
           SELECT teammate_id, match_id, match_start_at, playlist,
                  ROW_NUMBER() OVER (PARTITION BY teammate_id
                                     ORDER BY match_start_at DESC NULLS LAST, match_id DESC) AS position
           FROM shared_matches
         ), teammate_history AS (
           SELECT teammate_id,
                  jsonb_agg(jsonb_build_object(
                    'match_id', match_id::text, 'match_start_at', match_start_at, 'playlist', playlist
                  ) ORDER BY match_start_at DESC NULLS LAST, match_id DESC) AS matches
           FROM teammate_recent_matches
           WHERE position <= 10
           GROUP BY teammate_id
         )
         SELECT identity.id::text AS player_id, identity.epic_id,
                identity.latest_player_name AS display_name,
                summary.matches_together, summary.last_shared_match_at,
                history.matches AS shared_matches
         FROM teammate_summary AS summary
         JOIN fortnite_replay.player_identity AS identity ON identity.id = summary.teammate_id
         LEFT JOIN teammate_history AS history ON history.teammate_id = summary.teammate_id
         ORDER BY summary.matches_together::bigint DESC, identity.id
         LIMIT $7 OFFSET $8`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
    ]);
    return {
      found: countResult.rows[0]?.player_exists === true,
      total: safeCount(countResult.rows[0]?.total ?? '0', 'teammate count'),
      items: result.rows.map((row) => ({
        player_id: safeCount(String(row.player_id), 'teammate player id'),
        epic_id: row.epic_id == null ? null : String(row.epic_id),
        display_name: row.display_name == null ? null : String(row.display_name),
        matches_together: safeCount(String(row.matches_together), 'shared match count'),
        last_shared_match_at: row.last_shared_match_at == null
          ? null : timestamp(row.last_shared_match_at as Date | string),
        shared_matches: mapJsonArray(row.shared_matches).map((match) => ({
          match_id: safeCount(String(match.match_id), 'shared match id'),
          match_start_at: match.match_start_at == null
            ? null : timestamp(match.match_start_at as Date | string),
          playlist: match.playlist == null ? null : String(match.playlist),
        })),
      })),
    };
  }

  async getPlayerTreasureEvents(
    playerId: number,
    filters: PlayerAnalyticsFilters,
    page: number,
    pageSize: number,
  ): Promise<{ items: PlayerTreasureEvent[]; total: number; found: boolean }> {
    const values = playerFilterValues(playerId, filters);
    const [countResult, result] = await Promise.all([
      pool.query<{ total: string; player_exists: boolean }>(
        `WITH target_matches AS (
          SELECT DISTINCT match.id
          FROM fortnite_replay.game_match AS match
          JOIN fortnite_replay.match_player AS participant ON participant.match_id = match.id
          WHERE participant.player_identity_id = $1
            AND match.utc_time_started_match >= COALESCE($2::timestamptz, '-infinity'::timestamptz)
            AND match.utc_time_started_match < COALESCE($3::timestamptz, 'infinity'::timestamptz)
            AND ($4::text IS NULL OR match.current_playlist = $4)
            AND ($5::text IS NULL OR match.map_info = $5)
            AND ($6::text IS NULL OR $6 = (
              SELECT attempt.parse_mode
              FROM fortnite_replay.match_processing_attempt AS link
              JOIN fortnite_replay.processing_attempt AS attempt ON attempt.id = link.processing_attempt_id
              WHERE link.match_id = match.id
              ORDER BY attempt.received_at DESC, attempt.id DESC
              LIMIT 1
            ))
        )
        SELECT COUNT(*)::text AS total,
               EXISTS (SELECT 1 FROM fortnite_replay.player_identity AS identity
                       WHERE identity.id = $1 AND identity.bot_id IS NULL
                         AND (identity.epic_id IS NOT NULL OR identity.platform_unique_net_id IS NOT NULL))
                 AS player_exists
        FROM fortnite_replay.treasure_event AS event
        JOIN fortnite_replay.match_player AS participant
          ON participant.match_id = event.match_id
         AND participant.player_identity_id = $1
         AND participant.replay_player_id = event.player_replay_id
        JOIN target_matches AS target ON target.id = event.match_id`,
        values,
      ),
      pool.query<Record<string, unknown>>(
        `${PLAYER_MATCH_CTES}
         SELECT event.id::text AS id, event.match_id::text AS match_id,
                target.match_start_at, target.playlist, event.prize_id,
                event.source_container, event.time_seconds,
                COALESCE(identity.latest_player_name, participant.player_name) AS player_name
         FROM fortnite_replay.treasure_event AS event
         JOIN target_matches AS target ON target.match_id = event.match_id
         JOIN fortnite_replay.match_player AS participant
           ON participant.match_id = event.match_id
          AND participant.player_identity_id = $1
          AND participant.replay_player_id = event.player_replay_id
         LEFT JOIN fortnite_replay.player_identity AS identity
           ON identity.id = participant.player_identity_id
         ORDER BY target.match_start_at DESC NULLS LAST, event.time_seconds DESC NULLS LAST, event.id DESC
         LIMIT $7 OFFSET $8`,
        [...values, pageSize, (page - 1) * pageSize],
      ),
    ]);
    return {
      found: countResult.rows[0]?.player_exists === true,
      total: safeCount(countResult.rows[0]?.total ?? '0', 'treasure event count'),
      items: result.rows.map((row) => ({
        id: safeCount(String(row.id), 'treasure event id'),
        match_id: safeCount(String(row.match_id), 'match id'),
        match_start_at: row.match_start_at == null ? null : timestamp(row.match_start_at as Date | string),
        playlist: row.playlist == null ? null : String(row.playlist),
        prize_id: row.prize_id == null ? null : String(row.prize_id),
        source_container: row.source_container == null ? null : String(row.source_container),
        time_seconds: nullableNumberValue(row.time_seconds, 'treasure event time'),
        player_name: row.player_name == null ? null : String(row.player_name),
        classification: 'unclassified',
        player_attribution: 'direct',
      })),
    };
  }

  async getScreenTotals(): Promise<ScreenTotals> {
    const result = await pool.query<{
      identified_players: string;
      matches_recorded: string;
      container_interactions_observed: string;
      treasure_events_observed: string;
    }>(`SELECT
      (SELECT COUNT(*) FROM fortnite_replay.player_identity AS player
       WHERE EXISTS (SELECT 1 FROM fortnite_replay.match_player AS participant
                     WHERE participant.player_identity_id = player.id AND participant.is_bot = false))::text AS identified_players,
      (SELECT COUNT(*) FROM fortnite_replay.game_match)::text AS matches_recorded,
      (SELECT COUNT(*) FROM fortnite_replay.container_interaction)::text AS container_interactions_observed,
      (SELECT COUNT(*) FROM fortnite_replay.treasure_event)::text AS treasure_events_observed`);
    const row = result.rows[0];
    if (!row) throw new Error('Analytics screen totals were not returned.');
    return {
      identified_players: safeCount(row.identified_players, 'identified player count'),
      matches_recorded: safeCount(row.matches_recorded, 'match count'),
      container_interactions_observed: safeCount(row.container_interactions_observed, 'interaction count'),
      treasure_events_observed: safeCount(row.treasure_events_observed, 'treasure event count'),
    };
  }

  async getScreenPlayers(
    search: string | undefined,
    sort: ScreenPlayerSort,
    page: number,
    pageSize: number,
  ): Promise<{ items: ScreenPlayer[]; total: number; page: number; page_size: number }> {
    const pattern = search === undefined ? null : `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    const where = `EXISTS (SELECT 1 FROM fortnite_replay.match_player AS participant
                           WHERE participant.player_identity_id = player.id AND participant.is_bot = false)
      AND ($1::text IS NULL OR player.latest_player_name ILIKE $1 ESCAPE '\\'
           OR player.epic_id ILIKE $1 ESCAPE '\\' OR player.platform_unique_net_id ILIKE $1 ESCAPE '\\')`;
    const counts = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM fortnite_replay.player_identity AS player WHERE ${where}`,
      [pattern],
    );
    const total = safeCount(counts.rows[0].total, 'player count');
    const result = await pool.query<{
      player_id: string;
      display_name: string | null;
      matches_played: string;
      container_interactions_observed: string;
      treasure_events_observed: string;
    }>(`SELECT * FROM (SELECT player.id::text AS player_id, player.latest_player_name AS display_name,
      (SELECT COUNT(DISTINCT participant.match_id) FROM fortnite_replay.match_player AS participant
       WHERE participant.player_identity_id = player.id)::text AS matches_played,
      (SELECT COUNT(*) FROM fortnite_replay.container_interaction AS interaction
       JOIN fortnite_replay.match_player AS participant
         ON participant.match_id = interaction.match_id
        AND participant.replay_player_id = interaction.searching_player_replay_id
       WHERE participant.player_identity_id = player.id)::text AS container_interactions_observed,
      (SELECT COUNT(*) FROM fortnite_replay.treasure_event AS event
       JOIN fortnite_replay.match_player AS participant
         ON participant.match_id = event.match_id
        AND participant.replay_player_id = event.player_replay_id
       WHERE participant.player_identity_id = player.id)::text AS treasure_events_observed
      FROM fortnite_replay.player_identity AS player WHERE ${where}) AS player_stats
      ORDER BY ${sort}::bigint DESC, player_id::bigint ASC LIMIT $2 OFFSET $3`,
    [pattern, pageSize, (page - 1) * pageSize]);
    return {
      items: result.rows.map((row, index) => ({
        position: (page - 1) * pageSize + index + 1,
        player_id: safeCount(row.player_id, 'player id'),
        display_name: row.display_name,
        matches_played: safeCount(row.matches_played, 'match count'),
        container_interactions_observed: safeCount(row.container_interactions_observed, 'interaction count'),
        treasure_events_observed: safeCount(row.treasure_events_observed, 'treasure event count'),
      })),
      total, page, page_size: pageSize,
    };
  }

  async getPlaylistCounts(): Promise<Array<{ playlist: string | null; matches_recorded: number }>> {
    const result = await pool.query<{ playlist: string | null; matches_recorded: string }>(
      `SELECT current_playlist AS playlist, COUNT(*)::text AS matches_recorded
       FROM fortnite_replay.game_match GROUP BY current_playlist
       ORDER BY COUNT(*) DESC, current_playlist ASC NULLS LAST`,
    );
    return result.rows.map((row) => ({
      playlist: row.playlist,
      matches_recorded: safeCount(row.matches_recorded, 'playlist match count'),
    }));
  }

  async getHome(limit: number): Promise<AnalyticsHome> {
    const [counts, ranking, activity] = await Promise.all([
      pool.query<HomeCounts>(
        `SELECT
           (SELECT COUNT(DISTINCT player.id)
            FROM fortnite_replay.player_identity AS player
            WHERE player.bot_id IS NULL
              AND (player.epic_id IS NOT NULL OR player.platform_unique_net_id IS NOT NULL)
           )::text AS players,
           (SELECT COUNT(*) FROM fortnite_replay.treasure_event)::text AS treasure_events`,
      ),
      pool.query<RankingRow>(
        `SELECT player.id::text AS player_id,
                MAX(COALESCE(player.latest_player_name, participant.player_name)) AS display_name,
                COUNT(*)::text AS value
         FROM fortnite_replay.container_interaction AS interaction
         JOIN fortnite_replay.match_player AS participant
           ON participant.match_id = interaction.match_id
          AND participant.replay_player_id = interaction.searching_player_replay_id
         JOIN fortnite_replay.player_identity AS player
           ON player.id = participant.player_identity_id
         WHERE player.bot_id IS NULL
           AND (player.epic_id IS NOT NULL OR player.platform_unique_net_id IS NOT NULL)
         GROUP BY player.id
         ORDER BY COUNT(*) DESC, player.id ASC
         LIMIT $1`,
        [limit],
      ),
      pool.query<ActivityRow>(
        `SELECT event.id, event.event_type, event.player_id, event.player_name,
                event.match_id, event.observed_value, event.received_at,
                event.event_time_seconds, event.description
         FROM (
           SELECT 'container_interaction:' || interaction.id::text AS id,
                  'container_interaction'::text AS event_type,
                  identity.id AS player_id,
                  COALESCE(identity.latest_player_name, participant.player_name) AS player_name,
                  interaction.match_id,
                  interaction.container_label AS observed_value,
                  attempt.received_at,
                  interaction.time_seconds AS event_time_seconds,
                  CASE
                    WHEN interaction.interaction_kind = 'loot_cannon'
                      THEN 'Container interaction observed for a loot cannon.'
                    ELSE 'Container interaction observed; this does not confirm a chest opening.'
                  END AS description
           FROM fortnite_replay.container_interaction AS interaction
           JOIN fortnite_replay.processing_attempt AS attempt
             ON attempt.id = interaction.processing_attempt_id
           LEFT JOIN fortnite_replay.match_player AS participant
             ON participant.match_id = interaction.match_id
            AND participant.replay_player_id = interaction.searching_player_replay_id
           LEFT JOIN fortnite_replay.player_identity AS identity
             ON identity.id = participant.player_identity_id
           UNION ALL
           SELECT 'treasure_event:' || event.id::text,
                  'treasure_event'::text,
                  identity.id,
                  COALESCE(identity.latest_player_name, participant.player_name),
                  event.match_id,
                  event.prize_id,
                  attempt.received_at,
                  event.time_seconds,
                  'Treasure event observed; reward classification is unavailable.'
           FROM fortnite_replay.treasure_event AS event
           JOIN fortnite_replay.processing_attempt AS attempt
             ON attempt.id = event.processing_attempt_id
           LEFT JOIN fortnite_replay.match_player AS participant
             ON participant.match_id = event.match_id
            AND participant.replay_player_id = event.player_replay_id
           LEFT JOIN fortnite_replay.player_identity AS identity
             ON identity.id = participant.player_identity_id
           UNION ALL
           SELECT 'prize_handler_grant:' || event.id::text,
                  'prize_handler_grant'::text,
                  identity.id,
                  COALESCE(identity.latest_player_name, participant.player_name),
                  event.match_id,
                  event.handler,
                  attempt.received_at,
                  event.time_seconds,
                  'Prize-handler grant observed; this does not confirm a token.'
           FROM fortnite_replay.prize_handler_grant AS event
           JOIN fortnite_replay.processing_attempt AS attempt
             ON attempt.id = event.processing_attempt_id
           LEFT JOIN fortnite_replay.match_player AS participant
             ON participant.match_id = event.match_id
            AND participant.replay_player_id = event.player_replay_id
           LEFT JOIN fortnite_replay.player_identity AS identity
             ON identity.id = participant.player_identity_id
         ) AS event
         ORDER BY event.received_at DESC, event.id DESC
         LIMIT $1`,
        [limit],
      ),
    ]);

    const countsRow = counts.rows[0];
    if (!countsRow) throw new Error('Analytics home counts were not returned.');
    const rankingItems = ranking.rows.map((row, index) => ({
      position: index + 1,
      player_id: safeCount(row.player_id, 'player id'),
      display_name: row.display_name,
      value: safeCount(row.value, 'container interaction count'),
    }));

    return {
      indicators: {
        chests: {
          value: null,
          availability: 'unavailable',
          metric: 'confirmed_chest_opens',
          description: 'Confirmed number of opened chests.',
          reason: CHEST_UNAVAILABLE_REASON,
        },
        players: {
          value: safeCount(countsRow.players, 'identified player count'),
          availability: 'available',
          metric: 'identified_players',
          description: 'Distinct non-bot player identities with an Epic ID or platform network ID.',
        },
        treasures: {
          value: safeCount(countsRow.treasure_events, 'treasure event count'),
          availability: 'available',
          metric: 'treasure_events_observed',
          description: 'Recorded treasure event rows; not a count of tokens.',
        },
        tokens: {
          value: null,
          availability: 'unavailable',
          metric: 'tokens_found',
          description: 'Number of classified tokens found.',
          reason: TOKEN_UNAVAILABLE_REASON,
        },
      },
      ranking: {
        availability: 'available',
        metric: 'container_interactions',
        description: 'Observed container interactions by identified non-bot player; not confirmed chest openings.',
        items: rankingItems,
      },
      hall_of_fame: {
        availability: 'unavailable',
        metric: 'token_holders',
        description: 'Players with confirmed token discoveries.',
        reason: TOKEN_UNAVAILABLE_REASON,
        items: [],
      },
      recent_activity: activity.rows.map((row) => ({
        id: row.id,
        event_type: row.event_type,
        player_id: row.player_id === null ? null : safeCount(row.player_id, 'player id'),
        player_name: row.player_name,
        match_id: safeCount(row.match_id, 'match id'),
        observed_value: row.observed_value,
        received_at: timestamp(row.received_at),
        event_time_seconds: row.event_time_seconds,
        description: row.description,
      })),
    };
  }
}

const PLAYER_MATCH_CTES = `WITH target_matches AS (
  SELECT DISTINCT ON (match.id)
         match.id AS match_id, participant.id AS match_player_id,
         match.utc_time_started_match AS match_start_at,
         match.current_playlist AS playlist, match.map_info, match.max_players,
         participant.team_index,
         participant.placement, participant.kills, participant.team_kills,
         participant.replay_player_id,
         COALESCE((
           SELECT attempt.status = 'succeeded'
             AND attempt.parse_mode IN ('Normal', 'Full')
             AND jsonb_typeof(
               attempt.snapshot_data #> '{data,observations,containerInteractions}'
             ) = 'array'
             AND EXISTS (
               SELECT 1 FROM fortnite_replay.processing_section AS section
               WHERE section.processing_attempt_id = attempt.id
                 AND section.section_name = 'observations'
                 AND section.value_state = 'present'
             )
           FROM fortnite_replay.match_processing_attempt AS link
           JOIN fortnite_replay.processing_attempt AS attempt ON attempt.id = link.processing_attempt_id
           WHERE link.match_id = match.id
           ORDER BY attempt.received_at DESC, attempt.id DESC
           LIMIT 1
         ), false) AS container_data_covered
  FROM fortnite_replay.game_match AS match
  JOIN fortnite_replay.match_player AS participant ON participant.match_id = match.id
  WHERE participant.player_identity_id = $1
    AND match.utc_time_started_match >= COALESCE($2::timestamptz, '-infinity'::timestamptz)
    AND match.utc_time_started_match < COALESCE($3::timestamptz, 'infinity'::timestamptz)
    AND ($4::text IS NULL OR match.current_playlist = $4)
    AND ($5::text IS NULL OR match.map_info = $5)
    AND ($6::text IS NULL OR $6 = (
      SELECT attempt.parse_mode
      FROM fortnite_replay.match_processing_attempt AS link
      JOIN fortnite_replay.processing_attempt AS attempt ON attempt.id = link.processing_attempt_id
      WHERE link.match_id = match.id
      ORDER BY attempt.received_at DESC, attempt.id DESC
      LIMIT 1
    ))
  ORDER BY match.id, participant.id
)`;

function playerFilterValues(playerId: number, filters: PlayerAnalyticsFilters): unknown[] {
  return [playerId, filters.from, filters.to, filters.playlist, filters.mapInfo, filters.parseMode];
}

function nullableCount(value: unknown, label: string): number | null {
  return value == null ? null : safeCount(String(value), label);
}

function nullableNumberValue(value: unknown, label: string): number | null {
  if (value == null) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new TypeError(`${label} is not a finite number.`);
  return parsed;
}

function mapJsonArray(value: unknown): Array<Record<string, unknown>> {
  const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
  if (parsed == null) return [];
  if (!Array.isArray(parsed)) throw new TypeError('Expected an analytics JSON array.');
  return parsed.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new TypeError('Expected an analytics JSON object.');
    }
    return item as Record<string, unknown>;
  });
}

function mapJsonNumbers(value: Record<string, unknown>): Record<string, unknown> {
  const numericFields = new Set([
    'matches_played', 'interactions_observed', 'chests_observed',
    'matches_with_container_coverage', 'average_interactions_per_covered_match',
    'average_chests_per_covered_match', 'record_interactions_in_match',
    'record_chests_in_match', 'wins', 'placement', 'matches',
    'container_interactions_observed', 'chests', 'treasure_events_observed',
  ]);
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' && numericFields.has(key)) {
      result[key] = numericFields.has(key) && item.includes('.')
        ? nullableNumberValue(item, key)
        : safeCount(item, key);
    } else if (typeof item === 'number' && numericFields.has(key)) {
      result[key] = item;
    } else if (Array.isArray(item)) {
      result[key] = item.map((nested) => {
        if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)) {
          return mapJsonNumbers(nested as Record<string, unknown>);
        }
        return nested;
      });
    } else if (item === null || typeof item === 'number' || typeof item === 'boolean' || typeof item === 'string') {
      result[key] = item;
    } else {
      result[key] = item;
    }
  }
  return result;
}

function safeCount(value: string, label: string): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new RangeError(`${label} is outside the safe integer range.`);
  }
  return count;
}

function timestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError('Invalid analytics activity timestamp.');
  return date.toISOString();
}
