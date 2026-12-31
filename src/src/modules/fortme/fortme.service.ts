import { Injectable } from '@nestjs/common';
import {
  FortmeApiResponse, FortmeDeliveryResult, FortmeExpiredDuels, FortmeExpiredDuelsRequest, FortmeTelegramContext, FortmeTemporaryMessage, FortmeTemporaryMessageResult,
} from '../../generated/fortme/models';
import { AwardsVote } from './awards/awards.vote';
import { BotRoutes, CallbackRoute, callbackRoute, CommandDispatcher, ID, isBotId, isChatId, isObject, isPositive, isUuid, OWNER, repliedUser, UUID } from './command-dispatcher';
import { ElementalCovers } from './elementals/elemental.covers';
import { ElementalService } from './elementals/elemental.service';
import { ElementalSocial } from './elementals/elemental.social';
import { FortmeAdmin } from './fortme.admin';
import { FortmeError } from './fortme.errors';
import { FortmeJobs } from './fortme.jobs';
import { FORTME_RESPONSES } from './fortme.responses';
import { FortmeRankings } from './fortme.rankings';
import { close } from './fortme.session';
import { GamesMenu } from './games/games.menu';
import { ComboService } from './skins/combo.service';
import { SkinFeature, SkinService } from './skins/skin.service';
import { UserConfig } from './elementals/elemental.catalog';
import { DuelMove, X1Service } from './x1/x1.service';

const GAME = '([a-z0-9-]{1,30})';

/** Liga cada comando e botão do FortMe ao seu domínio. A validação e o acesso ficam no CommandDispatcher. */
@Injectable()
export class FortmeService {
  /** Os testes conferem que todo botão enviado tem uma rota aqui. */
  readonly callbacks: CallbackRoute[];
  private readonly dispatcher: CommandDispatcher;

  constructor(
    private readonly elementals: ElementalService,
    private readonly social: ElementalSocial,
    private readonly covers: ElementalCovers,
    private readonly skins: SkinService,
    private readonly combos: ComboService,
    private readonly x1: X1Service,
    private readonly rankings: FortmeRankings,
    private readonly admin: FortmeAdmin,
    private readonly jobs: FortmeJobs,
    private readonly awards: AwardsVote,
    private readonly games: GamesMenu,
  ) {
    const commands: BotRoutes['commands'] = {
      help: (session) => admin.help(session),
      ranking: (session) => rankings.show(session),
      elementais: (session) => elementals.modes(session),
      sprite: (session) => elementals.sprite(session),
      colecao: (session) => elementals.collection(session, false),
      faltam: (session) => elementals.collection(session, true),
      estatisticas: (session) => elementals.statistics(session, false),
      perfil: (session) => elementals.profile(session),
      configsprites: (session) => elementals.settings(session),
      comparar: async (session) => elementals.compare(session, await repliedUser(session)),
      guardioes: (session) => social.guardians(session),
      diario: (session) => social.diary(session),
      agradecer: async (session) => social.startThanks(session, (await repliedUser(session))?.userId ?? null),
      ajuda: (session) => social.help(session),
      jardim: (session) => covers.garden(session),
      addcapa: (session) => covers.choose(session),
      fortme: (session) => skins.skin(session, 'fortme'),
      fortgirl: (session) => skins.skin(session, 'fortgirl'),
      jonesyme: (session) => skins.skin(session, 'jonesyme'),
      tryhardme: (session) => skins.tryhard(session),
      combo: (session) => combos.create(session),
      x1: (session) => x1.challenge(session),
      x1stats: (session) => x1.stats(session),
      votacao: (session) => awards.show(session),
      games: (session) => games.show(session),
    };
    const on = callbackRoute;
    this.callbacks = [
      on('noop', () => ({ status: 'ok', response: { type: 'none' } })),
      on('el_close', () => close()),
      // Coleção
      on('el_mode_select', (session) => elementals.modes(session)),
      on('el_mode_(list|gal)', (session, [mode]) => elementals.categories(session, mode === 'gal')),
      on('el_mode_spr', (session) => elementals.sprites(session)),
      on(`el_cat_${ID}`, (session, [category]) => elementals.category(session, Number(category))),
      on(`el_(chk|dom)_${ID}_${ID}`, (session, [kind, variant, category]) =>
        elementals.toggleInCategory(session, Number(variant), Number(category), kind === 'dom')),
      on(`el_gal_${ID}_${ID}`, (session, [category, index]) => elementals.gallery(session, Number(category), Number(index))),
      on(`el_gal(tog|dom)_${ID}_${ID}_${ID}`, (session, [kind, category, index, variant]) =>
        elementals.toggleInGallery(session, Number(category), Number(index), Number(variant), kind === 'dom')),
      on(`el_var_${ID}`, (session, [variant]) => elementals.card(session, Number(variant))),
      on(`el_toggle_${ID}`, (session, [variant]) => elementals.toggleInCard(session, Number(variant))),
      on(`el_sp_${ID}`, (session, [sprite]) => elementals.spriteVariants(session, Number(sprite))),
      on(`el_s(tog|dom)_${ID}_${ID}`, (session, [kind, variant, sprite]) =>
        elementals.toggleInSprite(session, Number(variant), Number(sprite), kind === 'dom')),
      on(`el_supd_${ID}`, (session, [sprite]) => elementals.spriteMosaic(session, Number(sprite))),
      on(`el_spvar_${ID}`, (session, [variant]) => elementals.spriteCard(session, Number(variant))),
      on('el_updatemosaic', (session) => elementals.collection(session, false)),
      on('el_ignoraremosaic', () => elementals.ignoreMosaic()),
      on('el_stats', (session) => elementals.statistics(session, true)),
      on('el_perfil', (session) => elementals.profile(session)),
      on('el_config', (session) => elementals.settings(session)),
      on('el_cfg_(help|dm|mentions|ranking)', (session, [setting]) => elementals.toggleSetting(session, setting as keyof UserConfig)),
      // Capas
      on(`el_cnav_${ID}`, (session, [index]) => covers.gallery(session, Number(index))),
      on(`el_cset_${UUID}`, (session, [cover]) => covers.select(session, cover)),
      // Ajuda e agradecimentos
      on(`el_hlpspr_${ID}${OWNER}`, (session, [sprite]) => social.chooseVariant(session, Number(sprite)), 'owner'),
      on(`el_hlpvar_${ID}${OWNER}`, (session, [variant]) => social.confirmVariant(session, Number(variant)), 'owner'),
      on(`el_hlp_yes_${ID}${OWNER}`, (session, [variant]) => social.showHelpers(session, Number(variant)), 'owner'),
      on(`el_hlp_cancel${OWNER}`, () => close('Busca cancelada.'), 'owner'),
      on(`el_agr_cat_${ID}${OWNER}`, (session, [category]) => social.thanksVariants(session, Number(category)), 'owner'),
      on(`el_agr_tog_${ID}_${ID}${OWNER}`, (session, [variant, category]) => social.toggleThanks(session, Number(variant), Number(category)), 'owner'),
      on(`el_agr_back${OWNER}`, (session) => social.thanksCategories(session), 'owner'),
      on(`el_agr_cancel${OWNER}`, (session) => social.cancelThanks(session), 'owner'),
      on(`el_agr_end${OWNER}`, (session) => social.finishThanks(session), 'owner'),
      // Skins e duelos
      on(`(fortme|fortgirl|jonesyme)_(heart|hat)_${UUID}`, (session, [feature, vote, usage]) =>
        skins.vote(session, feature as SkinFeature, vote as 'heart' | 'hat', usage)),
      on(`cb_mix_${UUID}${OWNER}`, (session, [combo]) => combos.shuffle(session, combo), 'owner'),
      on(`cb_pub_${UUID}${OWNER}`, (session, [combo]) => combos.publish(session, combo), 'owner'),
      on(`cb_del_${UUID}${OWNER}`, (session, [combo]) => combos.unpublish(session, combo), 'owner'),
      on(`x1_(attack|defend|flee)_${UUID}`, (session, [move, duel]) => x1.play(session, move as DuelMove, duel)),
      // FNBR Awards
      on(`aw_h${OWNER}`, (session) => awards.show(session), 'owner'),
      on(`aw_c_${ID}_${ID}${OWNER}`, (session, [category, page]) => awards.category(session, Number(category), Number(page)), 'owner'),
      on(`aw_n_${ID}_${ID}${OWNER}`, (session, [nominee, page]) => awards.pick(session, Number(nominee), Number(page)), 'owner'),
      on(`aw_s${OWNER}`, (session) => awards.review(session), 'owner'),
      on(`aw_ok${OWNER}`, (session) => awards.submit(session), 'owner'),
      on(`aw_x${OWNER}`, () => awards.close(), 'owner'),
      // Jogos
      on(`gm_n_${ID}${OWNER}`, (session, [index]) => games.show(session, Number(index)), 'owner'),
      on(`gm_p_${GAME}${OWNER}`, (session, [code]) => games.play(session, code), 'owner'),
      on(`gm_r_${GAME}`, (session, [code]) => games.ranking(session, code)),
      on(`gm_x${OWNER}`, () => close(), 'owner'),
    ];
    this.dispatcher = new CommandDispatcher({ commands, callbacks: this.callbacks, commandsOf, isMenuOfReply: (data) => data.startsWith('el_'), responses: FORTME_RESPONSES });
  }

  command(command: string, context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return this.dispatcher.command(command, context);
  }

  callback(context: FortmeTelegramContext): Promise<FortmeApiResponse> {
    return this.dispatcher.callback(context);
  }

  async expiredDuels(input: FortmeExpiredDuelsRequest): Promise<FortmeExpiredDuels> {
    if (!isObject(input) || !isBotId(input.botId)) throw new FortmeError(400, 'Invalid bot.');
    return { duels: await this.x1.expire(input.botId) };
  }

  async temporaryMessage(jobId: string, input: FortmeTemporaryMessage): Promise<FortmeTemporaryMessageResult> {
    if (!sameJob(jobId, input) || !isChatId(input.chatId) || !isPositive(input.userId) || !isPositive(input.temporaryMessageId)
      || (input.commandMessageId !== undefined && !isPositive(input.commandMessageId))) {
      throw new FortmeError(400, 'Invalid job correlation.');
    }
    return this.jobs.recordTemporaryMessage(input);
  }

  async deliveryResult(jobId: string, input: FortmeDeliveryResult): Promise<void> {
    if (!sameJob(jobId, input) || !['delivered', 'failed'].includes(input.status)
      || (input.telegramFileId !== undefined && (typeof input.telegramFileId !== 'string' || !input.telegramFileId || input.telegramFileId.length > 1024))
      || (input.telegramMessageId !== undefined && !isPositive(input.telegramMessageId))) {
      throw new FortmeError(400, 'Invalid delivery result.');
    }
    await this.jobs.recordDeliveryResult(input);
  }
}

/** Comandos que abrem a tela do botão. Vazio para os que só fecham ou não fazem nada. */
function commandsOf(data: string): string[] {
  if (/^(noop|el_close|el_ignoraremosaic)$|^el_(hlp|agr)_cancel_|^(aw|gm)_x_/.test(data)) return [];
  const feature = /^(fortme|fortgirl|jonesyme|x1)_/.exec(data);
  if (feature) return [feature[1]];
  if (data.startsWith('cb_')) return ['combo'];
  if (data.startsWith('aw_')) return ['votacao'];
  if (data.startsWith('gm_')) return ['games'];
  if (/^el_c(nav|set)_/.test(data)) return ['addcapa'];
  if (data.startsWith('el_hlp')) return ['ajuda'];
  if (data.startsWith('el_agr_')) return ['agradecer'];
  if (data === 'el_updatemosaic') return ['colecao', 'faltam'];
  if (/^el_cfg_|^el_config$/.test(data)) return ['configsprites', 'elementais'];
  return ['elementais', 'sprite'];
}

function sameJob(jobId: string, input: { jobId: string; botId: string }): boolean {
  return isUuid(jobId) && isObject(input) && isUuid(input.jobId) && jobId.toLowerCase() === input.jobId.toLowerCase() && isBotId(input.botId);
}
