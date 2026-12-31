import { Injectable } from '@nestjs/common';
import { DEFAULT_COVER } from '../../games/games.assets';
import { findGame, Game, listGames, playUrl } from '../../games/games.store';
import { withCoins } from '../../games/games.texts';
import { gamesTelegram, shortNameOf } from '../../games/games.telegram';
import { say } from '../fortme.responses';
import { answer, button, html, Keyboard, markup, mediaSource, Notice, Reply, Session, text, visibility } from '../fortme.session';

/** Linhas que cabem num alerta do Telegram, de até 200 letras. */
const ALERT_ROWS = 5;

/**
 * Os jogos no Telegram. Com um jogo só, o /games já envia a mensagem dele; com mais, um navegador com a imagem, o título e a descrição de cada um.
 * Num bot em que o jogo ainda não foi criado no BotFather, o botão abre o site.
 */
@Injectable()
export class GamesMenu {
  async show(session: Session, index = 0): Promise<Reply> {
    // Fora do site e sem o nome curto neste bot, não há onde jogar. O jogo desligado aparece só para quem administra o bot, para testar.
    const games = (await listGames()).filter((game) => (game.isEnabled || session.isAdmin) && (game.isOnSite || shortNameOf(game, session.context.botId) !== null));
    if (!games.length) return text(say(session, 'games/empty'));
    const position = Math.min(index, games.length - 1);
    const game = games[position];
    const owner = session.context.telegramUserId;
    const hasGame = shortNameOf(game, session.context.botId) !== null;
    // Uma mensagem de jogo é sempre pública: com a resposta efêmera, só o navegador é pessoal.
    if (hasGame && games.length === 1 && !session.isPersonal) return gameMessage(session, game);
    const play = hasGame ? button('🎮 Jogar', `gm_p_${game.code}_${owner}`, 'success') : { text: '🎮 Jogar', url: playUrl(game.code), style: 'success' as const };
    return {
      status: 'ok',
      response: {
        type: 'photo', ...(mediaSource(null, game.imageUrl) ?? { fileUrl: DEFAULT_COVER }), parseMode: 'HTML', caption: caption(session, game),
        replyMarkup: markup([...navigation(games, position, owner), [play, button('✖️ Fechar', `gm_x_${owner}`)]]),
        ...visibility(session),
      },
    };
  }

  /** O navegador dá lugar ao jogo escolhido. */
  async play(session: Session, code: string): Promise<Reply> {
    const game = await findGame(code);
    if (!shortNameOf(game, session.context.botId) || !(game.isEnabled || session.isAdmin)) throw new Notice('Este jogo não está disponível agora.');
    const reply = gameMessage(session, game);
    return { ...reply, response: { ...reply.response!, action: 'replace' } };
  }

  /** O melhor de cada pessoa neste grupo, só para quem tocou. */
  async ranking({ context }: Session, code: string): Promise<Reply> {
    const [game, top] = await Promise.all([findGame(code), gamesTelegram.topOfChat(code, context.botId, context.telegramChatId, ALERT_ROWS)]);
    if (!top.length) return answer(`🏆 ${game.title}\n\nNinguém pontuou neste grupo ainda. Seja a primeira pessoa!`, true);
    const rows = top.map(({ position, name, score }) => `${position}. ${name.length > 18 ? `${name.slice(0, 17)}…` : name}: ${score.toLocaleString('pt-BR')}`);
    return answer(`🏆 ${game.title.slice(0, 30)}\n\n${rows.join('\n')}`, true);
  }
}

function gameMessage({ context }: Session, game: Game): Reply {
  const extras = [
    ...(context.chatType === 'private' ? [] : [button('🏆 Placar do grupo', `gm_r_${game.code}`)]),
    { text: '📤 Desafiar amigos', switch_inline_query: game.title },
  ];
  // O Telegram exige que o primeiro botão abra o jogo.
  return { status: 'ok', response: { type: 'game', gameShortName: shortNameOf(game, context.botId)!, replyMarkup: markup([[{ text: '🎮 Jogar', callback_game: {}, style: 'success' }], extras]) } };
}

const caption = (session: Session, { title, description, isEnabled }: Game): string =>
  say(session, 'games', { title: html(title), description: html(withCoins(description)), notice: isEnabled ? '' : '🧪 <i>Em teste: só a equipe consegue jogar.</i>' });

/** Com um jogo só não há o que navegar. */
function navigation(games: Game[], position: number, owner: number): Keyboard {
  if (games.length < 2) return [];
  const go = (label: string, target: number) => button(label, `gm_n_${(target + games.length) % games.length}_${owner}`);
  return [[go('◀️', position - 1), button(`${position + 1}/${games.length}`, 'noop'), go('▶️', position + 1)]];
}
