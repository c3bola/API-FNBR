import {
  AnalyticsHome,
  AnalyticsRepository,
  PlayerAnalyticsFilters,
  PlayerAnalyticsSummary,
} from './analytics.repository';

export class AnalyticsValidationError extends Error {}
export class AnalyticsNotFoundError extends Error {}

export class AnalyticsService {
  constructor(private readonly repository = new AnalyticsRepository()) {}

  async getHome(limit: unknown): Promise<AnalyticsHome> {
    return this.repository.getHome(parseLimit(limit, 10));
  }

  async getOverview(): Promise<AnalyticsHome['indicators']> {
    return (await this.repository.getHome(0)).indicators;
  }

  async getRankings(category: unknown, limit: unknown): Promise<AnalyticsHome['ranking']['items']> {
    if (category !== 'chests' && category !== 'tokens' && category !== 'treasures') {
      throw new AnalyticsValidationError('category must be chests, tokens, or treasures.');
    }
    if (category !== 'chests') return [];
    return (await this.repository.getHome(parseLimit(limit, 5))).ranking.items;
  }

  async getActivity(limit: unknown): Promise<AnalyticsHome['recent_activity']> {
    return (await this.repository.getHome(parseLimit(limit, 5))).recent_activity;
  }

  async getScreenHome(limit: unknown) {
    const parsedLimit = parsePositiveInteger(limit, 5, 'limit', 100);
    const [totals, players, home] = await Promise.all([
      this.repository.getScreenTotals(),
      this.repository.getScreenPlayers(undefined, 'container_interactions_observed', 1, parsedLimit),
      this.repository.getHome(parsedLimit),
    ]);
    return { totals, observed_interaction_ranking: players.items, recent_activity: home.recent_activity };
  }

  async getScreenStatistics() {
    const [totals, playlists] = await Promise.all([
      this.repository.getScreenTotals(),
      this.repository.getPlaylistCounts(),
    ]);
    return { totals, matches_by_playlist: playlists };
  }

  async getScreenPlayers(search: unknown, sort: unknown, page: unknown, pageSize: unknown) {
    if (search !== undefined && (typeof search !== 'string' || search.length > 200)) {
      throw new AnalyticsValidationError('search must be a string of at most 200 characters.');
    }
    const parsedSort = sort === undefined ? 'matches_played' : sort;
    if (parsedSort !== 'matches_played' && parsedSort !== 'container_interactions_observed'
        && parsedSort !== 'treasure_events_observed') {
      throw new AnalyticsValidationError('sort must be matches_played, container_interactions_observed, or treasure_events_observed.');
    }
    const parsedPage = parsePositiveInteger(page, 1, 'page', 1000000);
    const parsedPageSize = parsePositiveInteger(pageSize, 25, 'page_size', 100);
    const [totals, players] = await Promise.all([
      this.repository.getScreenTotals(),
      this.repository.getScreenPlayers(search, parsedSort, parsedPage, parsedPageSize),
    ]);
    return { totals, ...players };
  }

  async getPlayerSummary(playerId: unknown, query: Record<string, unknown>): Promise<PlayerAnalyticsSummary> {
    const id = parsePlayerId(playerId);
    const filters = parsePlayerFilters(query);
    const summary = await this.repository.getPlayerSummary(id, filters);
    if (!summary) throw new AnalyticsNotFoundError('Player identity was not found.');
    return summary;
  }

  async getPlayerHistory(
    playerId: unknown,
    query: Record<string, unknown>,
  ) {
    const id = parsePlayerId(playerId);
    const filters = parsePlayerFilters(query);
    const page = parsePositiveInteger(query.page, 1, 'page', 1000000);
    const pageSize = parsePositiveInteger(query.page_size, 25, 'page_size', 100);
    const sortOrder = query.sort_order === undefined ? 'desc' : query.sort_order;
    if (sortOrder !== 'asc' && sortOrder !== 'desc') {
      throw new AnalyticsValidationError('sort_order must be asc or desc.');
    }
    const history = await this.repository.getPlayerHistory(id, filters, page, pageSize, sortOrder);
    if (!history.found) throw new AnalyticsNotFoundError('Player identity was not found.');
    return {
      data: history.items,
      pagination: {
        page,
        page_size: pageSize,
        total: history.total,
        total_pages: Math.ceil(history.total / pageSize),
      },
    };
  }

  async getPlayerTeammates(
    playerId: unknown,
    query: Record<string, unknown>,
  ) {
    const id = parsePlayerId(playerId);
    const filters = parsePlayerFilters(query);
    const page = parsePositiveInteger(query.page, 1, 'page', 1000000);
    const pageSize = parsePositiveInteger(query.page_size, 25, 'page_size', 100);
    const result = await this.repository.getPlayerTeammates(id, filters, page, pageSize);
    if (!result.found) throw new AnalyticsNotFoundError('Player identity was not found.');
    return {
      data: result.items,
      pagination: { page, page_size: pageSize, total: result.total, total_pages: Math.ceil(result.total / pageSize) },
    };
  }

  async getPlayerTreasureEvents(
    playerId: unknown,
    query: Record<string, unknown>,
  ) {
    const id = parsePlayerId(playerId);
    const filters = parsePlayerFilters(query);
    const page = parsePositiveInteger(query.page, 1, 'page', 1000000);
    const pageSize = parsePositiveInteger(query.page_size, 25, 'page_size', 100);
    const result = await this.repository.getPlayerTreasureEvents(id, filters, page, pageSize);
    if (!result.found) throw new AnalyticsNotFoundError('Player identity was not found.');
    return {
      data: result.items,
      pagination: { page, page_size: pageSize, total: result.total, total_pages: Math.ceil(result.total / pageSize) },
    };
  }
}

function parsePlayerId(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)
      || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
    throw new AnalyticsValidationError('player_id must be a positive safe integer.');
  }
  return Number(value);
}

function parsePlayerFilters(query: Record<string, unknown>): PlayerAnalyticsFilters {
  const from = parseOptionalDateTime(query.from, 'from');
  const to = parseOptionalDateTime(query.to, 'to');
  if (from && to && from >= to) {
    throw new AnalyticsValidationError('from must be earlier than to.');
  }
  const playlist = parseOptionalString(query.playlist, 'playlist');
  const mapInfo = parseOptionalString(query.map_info, 'map_info');
  const parseMode = parseOptionalString(query.parse_mode, 'parse_mode');
  if (parseMode !== null && !['EventsOnly', 'Minimal', 'Normal', 'Full'].includes(parseMode)) {
    throw new AnalyticsValidationError('parse_mode is not supported.');
  }
  return { from, to, playlist, mapInfo, parseMode };
}

function parseOptionalDateTime(value: unknown, field: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 64 || !/^\d{4}-\d{2}-\d{2}T/.test(value)
      || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new AnalyticsValidationError(`${field} must be a valid date-time.`);
  }
  return new Date(value).toISOString();
}

function parseOptionalString(value: unknown, field: string): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 200) {
    throw new AnalyticsValidationError(`${field} must be a string of at most 200 characters.`);
  }
  return value;
}

function parsePositiveInteger(value: unknown, fallback: number, field: string, maximum: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)
      || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > maximum) {
    throw new AnalyticsValidationError(`${field} must be an integer from 1 to ${maximum}.`);
  }
  return Number(value);
}

function parseLimit(value: unknown, defaultValue: number): number {
  if (value === undefined) return defaultValue;
  if (
    typeof value !== 'string'
    || !/^\d+$/.test(value)
    || !Number.isSafeInteger(Number(value))
    || Number(value) < 1
  ) {
    throw new AnalyticsValidationError('limit must be a positive safe integer.');
  }
  return Math.min(Number(value), 100);
}
