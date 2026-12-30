import { Router } from 'express';
import { ApiRequest, route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { fortcardsAudiences } from './fortcards.audiences';
import { fortcardsBot } from './fortcards.bot';
import { readSettings, saveSettings } from './fortcards.config';
import { CardFilter } from './fortcards.cards';
import { fortcardsCatalog } from './fortcards.catalog';
import { fortcardsChanges } from './fortcards.changes';
import { readCardOrigins, saveCardOrigins } from './fortcards.card-origins';
import { fortcardsCoins } from './fortcards.coins';
import { fortcardsDraw } from './fortcards.draw';
import { fortcardsEffects } from './fortcards.effects';
import { fortcardsIssues } from './fortcards.issues';
import { fortcardsGuide } from './fortcards.guide';
import { fortcardsPackCards } from './fortcards.pack-cards';
import { fortcardsPacks } from './fortcards.packs';
import { fortcardsGroups } from './fortcards.groups';
import { membershipChanged } from './fortcards.membership';
import { fortcardsNotices } from './fortcards.notices';
import { fortcardsPanel } from './fortcards.panel';
import { DEFAULT_LEVELS, readLevels, saveLevels } from './fortcards.album-level';
import { fortcardsTradeLimits } from './fortcards.quota';
import { readTradeOptions, saveTradeOptions } from './fortcards.trade-options';
import { questChannels } from '../twitch/twitch.follows';
import { fortcardsRarities } from './fortcards.rarities-panel';
import { audioUpload } from '../../shared/middlewares/image-upload.middleware';
import { fortcardsSchedules } from './fortcards.schedules';
import { fortcardsSiteOptions } from './fortcards.site-options';
import { fortcardsStory, storeAudio } from './fortcards.story';

const fortcardsRoutes = Router();
const text = (request: ApiRequest, name: string) => request.query[name] as string | undefined;
const number = (request: ApiRequest, name: string) => request.query[name] === undefined ? undefined : Number(request.query[name]);
const filter = (request: ApiRequest): CardFilter => ({
  search: text(request, 'search'), source: text(request, 'source'), status: text(request, 'status'), rarity: text(request, 'rarity'),
  chapter: number(request, 'chapter'), season: text(request, 'season'), groupId: number(request, 'groupId'), audienceId: number(request, 'audienceId'),
  needsReview: request.query.needsReview === undefined ? undefined : String(request.query.needsReview) === 'true' });
const page = (request: ApiRequest) => ({ page: Number(request.query.page ?? 1), pageSize: Number(request.query.pageSize ?? 40) });

// Bot, com o token de serviço
fortcardsRoutes.post('/fortcards-bot/commands/:command', route((request) => fortcardsBot.command(request.params.command, request.body)));
fortcardsRoutes.post('/fortcards-bot/callbacks', route((request) => fortcardsBot.callback(request.body)));
fortcardsRoutes.post('/fortcards-bot/membership-changes', route((request) => membershipChanged(request.body.telegramUserId)));

// Painel
fortcardsRoutes.get('/fortcards/summary', route(() => fortcardsPanel.summary()));
fortcardsRoutes.get('/fortcards/settings', route(() => readSettings()));
fortcardsRoutes.put('/fortcards/settings', route((request) => saveSettings(request.body)));
fortcardsRoutes.get('/fortcards/coins', route(async () => ({ coins: fortcardsCoins.list() })));
fortcardsRoutes.put('/fortcards/coins', route((request) => fortcardsCoins.save(request.body)));
fortcardsRoutes.get('/fortcards/site-options', route(() => fortcardsSiteOptions.get()));
fortcardsRoutes.put('/fortcards/site-options', route((request) => fortcardsSiteOptions.save(request.body)));
fortcardsRoutes.get('/fortcards/guide', route(() => fortcardsGuide.get()));
fortcardsRoutes.put('/fortcards/guide', route((request) => fortcardsGuide.save(request.body)));
fortcardsRoutes.get('/fortcards/quest-order', route(() => fortcardsSiteOptions.questOrder()));
fortcardsRoutes.put('/fortcards/quest-order', route((request) => fortcardsSiteOptions.saveQuestOrder(request.body)));
fortcardsRoutes.get('/fortcards/draw-chances', route(() => fortcardsDraw.get()));
fortcardsRoutes.put('/fortcards/draw-chances', route((request) => fortcardsDraw.save(request.body)));
fortcardsRoutes.get('/fortcards/card-origins', route(() => readCardOrigins()));
fortcardsRoutes.put('/fortcards/card-origins', route((request) => saveCardOrigins(request.body)));
fortcardsRoutes.get('/fortcards/trade-options', route(() => readTradeOptions()));
fortcardsRoutes.put('/fortcards/trade-options', route((request) => saveTradeOptions(request.body)));
fortcardsRoutes.get('/fortcards/album-levels', route(async () => ({ current: await readLevels(), original: DEFAULT_LEVELS })));
fortcardsRoutes.put('/fortcards/album-levels', route((request) => saveLevels(request.body)));
fortcardsRoutes.get('/fortcards/trade-limits', route(() => fortcardsTradeLimits.get()));
fortcardsRoutes.put('/fortcards/trade-limits', route((request) => fortcardsTradeLimits.save(request.body)));

fortcardsRoutes.get('/fortcards/pack-cards', route(() => fortcardsPackCards.get()));
fortcardsRoutes.put('/fortcards/pack-cards', route((request) => fortcardsPackCards.save(request.body)));

fortcardsRoutes.get('/fortcards/cards', route((request) => fortcardsPanel.cards({ ...filter(request), ...page(request) })));
fortcardsRoutes.post('/fortcards/cards', route((request) => fortcardsPanel.createCard(request.body, currentUserId(request)), 201));
fortcardsRoutes.post('/fortcards/cards/status', route((request) => fortcardsPanel.change(request.body, currentUserId(request))));
fortcardsRoutes.post('/fortcards/cards/audience', route((request) => fortcardsAudiences.setCards(request.body, currentUserId(request))));
fortcardsRoutes.post('/fortcards/cards/rarity', route((request) => fortcardsRarities.setCards(request.body, currentUserId(request))));
fortcardsRoutes.post('/fortcards/cards/only', route((request) => fortcardsPanel.only(request.body, currentUserId(request))));
fortcardsRoutes.post('/fortcards/cards/sync', route(() => fortcardsCatalog.sync()));
fortcardsRoutes.put('/fortcards/cards/:cardId', route((request) => fortcardsPanel.updateCard(Number(request.params.cardId), request.body, currentUserId(request))));

fortcardsRoutes.get('/fortcards/changes', route(() => fortcardsChanges.list()));
fortcardsRoutes.post('/fortcards/changes/:changeId/undo', route((request) => fortcardsChanges.undo(Number(request.params.changeId), currentUserId(request))));

fortcardsRoutes.get('/fortcards/schedules', route(() => fortcardsSchedules.list()));
fortcardsRoutes.post('/fortcards/schedules', route((request) => fortcardsSchedules.create(request.body, currentUserId(request)), 201));
fortcardsRoutes.delete('/fortcards/schedules/:scheduleId', route((request) => fortcardsSchedules.remove(Number(request.params.scheduleId))));

fortcardsRoutes.get('/fortcards/seasons', route(() => fortcardsPanel.seasons()));
fortcardsRoutes.get('/fortcards/groups', route(() => fortcardsGroups.list()));
fortcardsRoutes.post('/fortcards/groups', route((request) => fortcardsGroups.save(null, request.body), 201));
fortcardsRoutes.put('/fortcards/groups/:groupId', route((request) => fortcardsGroups.save(Number(request.params.groupId), request.body)));
fortcardsRoutes.delete('/fortcards/groups/:groupId', route((request) => fortcardsGroups.remove(Number(request.params.groupId))));
fortcardsRoutes.post('/fortcards/groups/:groupId/cards', route((request) => fortcardsGroups.setCards(Number(request.params.groupId), request.body, currentUserId(request))));

fortcardsRoutes.get('/fortcards/audiences', route(() => fortcardsAudiences.list()));
fortcardsRoutes.post('/fortcards/audiences', route((request) => fortcardsAudiences.save(null, request.body), 201));
fortcardsRoutes.put('/fortcards/audiences/:audienceId', route((request) => fortcardsAudiences.save(Number(request.params.audienceId), request.body)));
fortcardsRoutes.delete('/fortcards/audiences/:audienceId', route((request) => fortcardsAudiences.remove(Number(request.params.audienceId))));
fortcardsRoutes.get('/fortcards/audiences/:audienceId/members', route((request) => fortcardsAudiences.members(Number(request.params.audienceId))));
fortcardsRoutes.post('/fortcards/audiences/:audienceId/members', route((request) => fortcardsAudiences.setMember(Number(request.params.audienceId), request.body)));

fortcardsRoutes.get('/fortcards/covers', route(() => fortcardsPanel.covers()));
fortcardsRoutes.post('/fortcards/covers', route((request) => fortcardsPanel.saveCover(null, request.body, currentUserId(request)), 201));
fortcardsRoutes.put('/fortcards/covers/:coverId', route((request) => fortcardsPanel.saveCover(Number(request.params.coverId), request.body, currentUserId(request))));
fortcardsRoutes.delete('/fortcards/covers/:coverId', route((request) => fortcardsPanel.deleteCover(Number(request.params.coverId))));

fortcardsRoutes.get('/fortcards/chats', route(() => fortcardsPanel.chats()));
fortcardsRoutes.get('/fortcards/quest-channels', route(() => questChannels()));
fortcardsRoutes.get('/fortcards/quests', route(() => fortcardsPanel.quests()));
fortcardsRoutes.post('/fortcards/quests', route((request) => fortcardsPanel.saveQuest(null, request.body), 201));
fortcardsRoutes.put('/fortcards/quests/:questId', route((request) => fortcardsPanel.saveQuest(Number(request.params.questId), request.body)));
fortcardsRoutes.delete('/fortcards/quests/:questId', route((request) => fortcardsPanel.deleteQuest(Number(request.params.questId))));

fortcardsRoutes.get('/fortcards/players', route((request) => fortcardsPanel.players({ search: text(request, 'search'), ...page(request) })));
fortcardsRoutes.get('/fortcards/players/:userId', route((request) => fortcardsPanel.player(request.params.userId)));
fortcardsRoutes.post('/fortcards/players/:userId/bonus', route((request) => fortcardsPanel.bonus(request.params.userId, request.body, currentUserId(request))));

fortcardsRoutes.post('/fortcards/deliveries', route((request) => fortcardsPanel.deliver(request.body, currentUserId(request)), 201));

fortcardsRoutes.get('/fortcards/trades', route((request) => fortcardsPanel.trades({ status: text(request, 'status'), ...page(request) })));
fortcardsRoutes.post('/fortcards/trades/:tradeId/cancel', route((request) => fortcardsPanel.cancelTrade(request.params.tradeId)));

// Inconsistências na entrega de cards
fortcardsRoutes.get('/fortcards/issues', route((request) => fortcardsIssues.list({ kind: text(request, 'kind'), status: text(request, 'status'), ...page(request) })));
fortcardsRoutes.post('/fortcards/issues/scan', route(async () => ({ open: await fortcardsIssues.scan() })));
fortcardsRoutes.post('/fortcards/issues/:issueId/decision', route((request) => fortcardsIssues.decide(Number(request.params.issueId), request.body, currentUserId(request))));

// Efeitos do site
fortcardsRoutes.get('/fortcards/effects', route(() => fortcardsEffects.list()));
fortcardsRoutes.post('/fortcards/effects', route((request) => fortcardsEffects.save(null, request.body), 201));
fortcardsRoutes.put('/fortcards/effects/:effectId', route((request) => fortcardsEffects.save(Number(request.params.effectId), request.body)));
fortcardsRoutes.delete('/fortcards/effects/:effectId', route((request) => fortcardsEffects.remove(Number(request.params.effectId))));
fortcardsRoutes.put('/fortcards/effect-rules', route((request) => fortcardsEffects.setRules(request.body.rules)));
fortcardsRoutes.get('/fortcards/pack-animation', route(() => fortcardsPacks.get()));
fortcardsRoutes.put('/fortcards/pack-animation', route((request) => fortcardsPacks.save(request.body)));

// Raridades
fortcardsRoutes.get('/fortcards/rarities', route(() => fortcardsRarities.list()));
fortcardsRoutes.put('/fortcards/rarities/:rarity', route((request) => fortcardsRarities.save(request.params.rarity, request.body, currentUserId(request))));
fortcardsRoutes.delete('/fortcards/rarities/:rarity', route((request) => fortcardsRarities.reset(request.params.rarity)));

// Notificações
fortcardsRoutes.get('/fortcards/notices', route((request) => fortcardsNotices.list({ kind: text(request, 'kind'), page: Number(request.query.page ?? 1), pageSize: Number(request.query.pageSize ?? 20) })));
fortcardsRoutes.post('/fortcards/notices', route((request) => fortcardsNotices.create(request.body, currentUserId(request)), 201));
fortcardsRoutes.delete('/fortcards/notices/:noticeId', route((request) => fortcardsNotices.remove(Number(request.params.noticeId))));
fortcardsRoutes.get('/fortcards/notice-settings', route(() => fortcardsNotices.settings()));
fortcardsRoutes.put('/fortcards/notice-settings', route((request) => fortcardsNotices.saveRules(request.body.rules)));

// Álbuns ilustrados
const story = (request: ApiRequest) => Number(request.params.storyId);
const storyPage = (request: ApiRequest) => Number(request.params.pageId);
fortcardsRoutes.get('/fortcards/stories', route(() => fortcardsStory.list()));
fortcardsRoutes.post('/fortcards/stories', route((request) => fortcardsStory.create(request.body, currentUserId(request)), 201));
fortcardsRoutes.get('/fortcards/stories/:storyId', route((request) => fortcardsStory.get(story(request))));
fortcardsRoutes.put('/fortcards/stories/:storyId', route((request) => fortcardsStory.update(story(request), request.body)));
fortcardsRoutes.delete('/fortcards/stories/:storyId', route((request) => fortcardsStory.remove(story(request))));
fortcardsRoutes.put('/fortcards/stories/:storyId/order', route((request) => fortcardsStory.reorder(story(request), request.body.pageIds)));
fortcardsRoutes.put('/fortcards/stories/:storyId/club', route((request) => fortcardsStory.setClub(story(request), request.body)));
fortcardsRoutes.post('/fortcards/stories/:storyId/pages', route((request) => fortcardsStory.addPage(story(request), request.body, currentUserId(request)), 201));
fortcardsRoutes.get('/fortcards/story-pages/:pageId', route((request) => fortcardsStory.page(storyPage(request))));
fortcardsRoutes.patch('/fortcards/story-pages/:pageId', route((request) => fortcardsStory.updatePage(storyPage(request), request.body)));
fortcardsRoutes.delete('/fortcards/story-pages/:pageId', route((request) => fortcardsStory.removePage(storyPage(request))));
fortcardsRoutes.get('/fortcards/story-pages/:pageId/versions/:version', route((request) => fortcardsStory.version(storyPage(request), Number(request.params.version))));
fortcardsRoutes.post('/fortcards/story-pages/:pageId/versions', route((request) => fortcardsStory.saveVersion(storyPage(request), request.body, currentUserId(request)), 201));
fortcardsRoutes.post('/fortcards/story-pages/:pageId/publish', route((request) => fortcardsStory.publish(storyPage(request), request.body.version)));
fortcardsRoutes.post('/fortcards/story-pages/:pageId/restore', route((request) => fortcardsStory.restore(storyPage(request), currentUserId(request)), 201));
fortcardsRoutes.post('/fortcards/story-pages/:pageId/preview', route((request) => fortcardsStory.preview(storyPage(request), request.body)));
fortcardsRoutes.post('/fortcards/story-audio', audioUpload, route((request) => storeAudio(request.file!.buffer), 201));

export { fortcardsRoutes };
