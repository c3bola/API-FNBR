import { Injectable } from '@nestjs/common';
import { DEFAULT_COVER } from '../../games/games.assets';
import { Game, listGames, playUrl } from '../../games/games.store';
import { say } from '../fortme.responses';
import { button, html, Keyboard, markup, mediaSource, Reply, Session, text, visibility } from '../fortme.session';

/** Navegador dos jogos do Elementário: a imagem, o título e a descrição de cada um. Só quem pediu troca de jogo; qualquer pessoa abre. */
@Injectable()
export class GamesMenu {
  async show(session: Session, index = 0): Promise<Reply> {
    // O jogo desligado aparece só para quem administra o bot, para testar.
    const games = (await listGames()).filter(({ isEnabled }) => isEnabled || session.isAdmin);
    if (!games.length) return text(say(session, 'games/empty'));
    const position = Math.min(index, games.length - 1);
    const game = games[position];
    const owner = session.context.telegramUserId;
    return {
      status: 'ok',
      response: {
        type: 'photo', ...(mediaSource(null, game.imageUrl) ?? { fileUrl: DEFAULT_COVER }), parseMode: 'HTML', caption: caption(session, game),
        replyMarkup: markup([...navigation(games, position, owner), [{ text: '🎮 Jogar', url: playUrl(game.code), style: 'success' }, button('✖️ Fechar', `gm_x_${owner}`)]]),
        ...visibility(session),
      },
    };
  }
}

const caption = (session: Session, { title, description, isEnabled }: Game): string =>
  say(session, 'games', { title: html(title), description: html(description), notice: isEnabled ? '' : '🧪 <i>Em teste: só a equipe consegue jogar.</i>' });

/** Com um jogo só não há o que navegar. */
function navigation(games: Game[], position: number, owner: number): Keyboard {
  if (games.length < 2) return [];
  const go = (label: string, target: number) => button(label, `gm_n_${(target + games.length) % games.length}_${owner}`);
  return [[go('◀️', position - 1), button(`${position + 1}/${games.length}`, 'noop'), go('▶️', position + 1)]];
}
