import { Injectable } from '@nestjs/common';
import { pool } from '../../../infra/database/postgres.config';
import { transaction } from '../../../infra/database/transaction';
import { awardsService, computeVotingState } from '../../awards/awards.service';
import { button, close, html, Keyboard, Notice, Reply, Session, text, withAnswer } from '../fortme.session';

/** Resposta pedida para quando não há o que votar. */
export const NO_VOTING = 'Não há votação aberta ou foi encerrada, até ano que vem.';
const PAGE_SIZE = 20;

interface OpenEvent { id: number; year: number; title: string; subtitle: string | null; endsAt: Date | null }
interface Category { id: number; slug: string; title: string; shortTitle: string; description: string | null; mode: 'single' | 'multiple'; max: number | null }
interface Nominee { id: number; categoryId: number; slug: string; name: string }
interface Ballot { event: OpenEvent; categories: Category[]; nominees: Nominee[]; picks: Map<number, number[]> }

/**
 * /votacao: a pessoa escolhe por categoria com botões e envia tudo de uma vez, uma única vez.
 * As escolhas ficam em `tb_ballot_draft` até o envio, que usa a mesma validação do site e vira uma cédula comum.
 */
@Injectable()
export class AwardsVote {
  /** O comando e o botão de voltar mostram a mesma lista de categorias. */
  async show(session: Session): Promise<Reply> {
    const ballot = await this.ready(session);
    return 'reply' in ballot ? ballot.reply : this.home(session, ballot);
  }

  async category(session: Session, categoryId: number, page: number): Promise<Reply> {
    const ballot = await this.ready(session);
    if ('reply' in ballot) return ballot.reply;
    const category = ballot.categories.find((item) => item.id === categoryId);
    if (!category) return this.home(session, ballot);
    return this.categoryScreen(session, ballot, category, page);
  }

  async pick(session: Session, nomineeId: number, page: number): Promise<Reply> {
    const ballot = await this.ready(session);
    if ('reply' in ballot) return ballot.reply;
    const nominee = ballot.nominees.find((item) => item.id === nomineeId);
    const category = nominee && ballot.categories.find((item) => item.id === nominee.categoryId);
    if (!nominee || !category) throw new Notice('Este indicado não está mais na votação.');
    const chosen = ballot.picks.get(category.id) ?? [];
    const removing = chosen.includes(nominee.id);
    if (!removing && category.mode === 'multiple' && category.max && chosen.length >= category.max) {
      throw new Notice(`Nesta categoria dá para escolher no máximo ${category.max}. Desmarque um para trocar.`);
    }
    await transaction(async (client) => {
      if (removing) {
        await client.query('DELETE FROM fnbrawards.tb_ballot_draft WHERE fk_id_user = $1 AND fk_id_nominee = $2', [session.userId, nominee.id]);
        return;
      }
      if (category.mode === 'single') {
        await client.query('DELETE FROM fnbrawards.tb_ballot_draft WHERE fk_id_user = $1 AND fk_id_category = $2', [session.userId, category.id]);
      }
      await client.query(
        `INSERT INTO fnbrawards.tb_ballot_draft (fk_id_event, fk_id_user, fk_id_category, fk_id_nominee) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`, [ballot.event.id, session.userId, category.id, nominee.id]);
    });
    const updated = (await this.load(session))!;
    // Na escolha única, marcar já resolve a categoria: volta para a lista.
    if (category.mode === 'single' && !removing) return withAnswer(this.home(session, updated), `✅ ${nominee.name}`);
    return withAnswer(this.categoryScreen(session, updated, category, page), removing ? `Desmarcado: ${nominee.name}` : `✅ ${nominee.name}`);
  }

  async review(session: Session): Promise<Reply> {
    const ballot = await this.ready(session);
    if ('reply' in ballot) return ballot.reply;
    const missing = ballot.categories.filter((category) => !ballot.picks.get(category.id)?.length);
    if (missing.length) throw new Notice(`Falta escolher em: ${missing.map((category) => category.shortTitle).join(', ')}.`);
    const lines = ballot.categories.map((category) => `<b>${html(category.shortTitle)}</b>: ${this.chosenNames(ballot, category).map(html).join(', ')}`);
    return text(
      `📨 <b>Confira seus votos no ${html(ballot.event.title)}</b>\n\n${lines.join('\n')}\n\n⚠️ Depois de enviar não dá para mudar.`,
      [[button('✅ Confirmar e enviar', `aw_ok_${session.context.telegramUserId}`)], [button('↩️ Voltar', `aw_h_${session.context.telegramUserId}`)]],
    );
  }

  async submit(session: Session): Promise<Reply> {
    const ballot = await this.ready(session);
    if ('reply' in ballot) return ballot.reply;
    const selections: Record<string, string[]> = {};
    for (const category of ballot.categories) {
      selections[category.slug] = (ballot.picks.get(category.id) ?? [])
        .map((id) => ballot.nominees.find((nominee) => nominee.id === id)?.slug).filter((slug): slug is string => Boolean(slug));
    }
    await awardsService.submitBallot(ballot.event.id, session.userId, { selections }, { once: true });
    await pool.query('DELETE FROM fnbrawards.tb_ballot_draft WHERE fk_id_event = $1 AND fk_id_user = $2', [ballot.event.id, session.userId]);
    return text(`🗳️ <b>Votos enviados!</b>\n\nObrigado por votar no <b>${html(ballot.event.title)}</b>, ${session.name}. Agora é torcer! 🏆`);
  }

  close(): Reply {
    return close();
  }

  // Telas ---------------------------------------------------------------------------------------------------------

  private home(session: Session, ballot: Ballot): Reply {
    const owner = session.context.telegramUserId;
    const done = ballot.categories.filter((category) => ballot.picks.get(category.id)?.length).length;
    const lines = ballot.categories.map((category) => {
      const count = ballot.picks.get(category.id)?.length ?? 0;
      return `${count ? '✅' : '⬜'} ${html(category.shortTitle)}${count > 1 ? ` (${count})` : ''}`;
    });
    const ends = ballot.event.endsAt
      ? `\n\n⏳ Votação até ${ballot.event.endsAt.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}.`
      : '';
    const keyboard: Keyboard = ballot.categories.map((category) => {
      const count = ballot.picks.get(category.id)?.length ?? 0;
      return [button(`${count ? '✅' : '⬜'} ${category.shortTitle}${count > 1 ? ` (${count})` : ''}`, `aw_c_${category.id}_0_${owner}`)];
    });
    keyboard.push([button(`📨 Enviar votos (${done}/${ballot.categories.length})`, `aw_s_${owner}`), button('✖️ Fechar', `aw_x_${owner}`)]);
    const site = process.env.AWARDS_SITE_URL?.trim();
    if (site && /^https:\/\//i.test(site)) keyboard.push([{ text: '🖼️ Ver os indicados com imagens', url: site }]);
    return text(
      `🏆 <b>${html(ballot.event.title)}</b>${ballot.event.subtitle ? `\n<i>${html(ballot.event.subtitle)}</i>` : ''}\n\n`
      + `Escolha seus favoritos em cada categoria e envie no final. <b>Os votos só podem ser enviados uma vez.</b>\n\n${lines.join('\n')}${ends}`,
      keyboard,
    );
  }

  private categoryScreen(session: Session, ballot: Ballot, category: Category, requestedPage: number): Reply {
    const owner = session.context.telegramUserId;
    const nominees = ballot.nominees.filter((nominee) => nominee.categoryId === category.id);
    const pages = Math.max(1, Math.ceil(nominees.length / PAGE_SIZE));
    const page = Math.min(Math.max(0, requestedPage), pages - 1);
    const shown = nominees.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const chosen = ballot.picks.get(category.id) ?? [];
    const rule = category.mode === 'single' ? 'Escolha um.' : category.max ? `Escolha até ${category.max}.` : 'Escolha quantos quiser.';
    const names = this.chosenNames(ballot, category);
    const buttons = shown.map((nominee) => button(`${chosen.includes(nominee.id) ? '✅ ' : ''}${nominee.name}`, `aw_n_${nominee.id}_${page}_${owner}`));
    // Nomes longos ficam cortados em duas colunas.
    const perRow = shown.some((nominee) => nominee.name.length > 18) ? 1 : 2;
    const keyboard: Keyboard = [];
    for (let index = 0; index < buttons.length; index += perRow) keyboard.push(buttons.slice(index, index + perRow));
    if (pages > 1) {
      keyboard.push([
        button(page > 0 ? '◀️' : '·', page > 0 ? `aw_c_${category.id}_${page - 1}_${owner}` : 'noop'),
        button(`${page + 1}/${pages}`, 'noop'),
        button(page < pages - 1 ? '▶️' : '·', page < pages - 1 ? `aw_c_${category.id}_${page + 1}_${owner}` : 'noop'),
      ]);
    }
    keyboard.push([button(category.mode === 'single' ? '↩️ Voltar' : '✔️ Pronto', `aw_h_${owner}`)]);
    return text(
      `🏆 <b>${html(category.title)}</b>${category.description ? `\n<i>${html(category.description)}</i>` : ''}\n\n${rule}`
      + `${names.length ? `\n\n<b>Suas escolhas:</b> ${names.map(html).join(', ')}` : ''}`,
      keyboard,
    );
  }

  private alreadyVoted(event: OpenEvent): Reply {
    return text(`✅ Você já votou no <b>${html(event.title)}</b>. Os votos só podem ser enviados uma vez.`);
  }

  private chosenNames(ballot: Ballot, category: Category): string[] {
    const chosen = ballot.picks.get(category.id) ?? [];
    return ballot.nominees.filter((nominee) => nominee.categoryId === category.id && chosen.includes(nominee.id)).map((nominee) => nominee.name);
  }

  // Dados ---------------------------------------------------------------------------------------------------------

  /** A votação aberta e as escolhas da pessoa, ou a resposta a dar quando não há o que votar ou ela já votou. */
  private async ready(session: Session): Promise<Ballot | { reply: Reply }> {
    const ballot = await this.load(session);
    if (!ballot) return { reply: text(NO_VOTING) };
    if (await this.voted(ballot.event.id, session.userId)) return { reply: this.alreadyVoted(ballot.event) };
    return ballot;
  }

  private async load(session: Session): Promise<Ballot | null> {
    const event = await openEvent();
    if (!event) return null;
    const [categories, nominees, picks] = await Promise.all([
      pool.query(
        `SELECT id_category AS id, slug, title, short_title AS "shortTitle", description, selection_mode AS mode, max_selections AS max
           FROM fnbrawards.tb_category WHERE fk_id_event = $1 ORDER BY sort_order, id_category`, [event.id]),
      pool.query(
        `SELECT n.id_nominee AS id, n.fk_id_category AS "categoryId", n.slug, n.name
           FROM fnbrawards.tb_nominee n JOIN fnbrawards.tb_category c ON c.id_category = n.fk_id_category
          WHERE c.fk_id_event = $1 ORDER BY n.sort_order, n.id_nominee`, [event.id]),
      pool.query(
        `SELECT d.fk_id_category AS "categoryId", d.fk_id_nominee AS "nomineeId"
           FROM fnbrawards.tb_ballot_draft d JOIN fnbrawards.tb_nominee n ON n.id_nominee = d.fk_id_nominee AND n.fk_id_category = d.fk_id_category
          WHERE d.fk_id_event = $1 AND d.fk_id_user = $2 ORDER BY d.created_at`, [event.id, session.userId]),
    ]);
    if (!categories.rows.length) return null;
    const chosen = new Map<number, number[]>();
    for (const row of picks.rows) chosen.set(row.categoryId, [...(chosen.get(row.categoryId) ?? []), row.nomineeId]);
    return { event, categories: categories.rows, nominees: nominees.rows, picks: chosen };
  }

  private async voted(eventId: number, userId: string): Promise<boolean> {
    return Boolean((await pool.query('SELECT 1 FROM fnbrawards.tb_ballot WHERE fk_id_event = $1 AND fk_id_user = $2', [eventId, userId])).rowCount);
  }
}

/** O evento com a votação aberta agora. O destaque vem primeiro, como no site. */
async function openEvent(): Promise<OpenEvent | null> {
  const { rows } = await pool.query(
    `SELECT id_event, year, title, subtitle, status, voting_starts_at, voting_ends_at FROM fnbrawards.tb_event
      WHERE status = 'open' ORDER BY is_featured DESC, year DESC, id_event DESC`);
  const row = rows.find((item) => computeVotingState(item).votingOpen);
  return row ? { id: row.id_event, year: row.year, title: row.title, subtitle: row.subtitle, endsAt: row.voting_ends_at } : null;
}
