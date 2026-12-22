import { Injectable } from '@nestjs/common';
import { Combo, combosService, SLOT_LABELS } from '../../combos/combos.service';
import { clubRightsService } from '../../vips/club-rights.service';
import { ElementalImages } from '../elementals/elemental.images';
import { answer, button, html, Keyboard, markup, Notice, Reply, self, Session, text } from '../fortme.session';

const HELP = [
  '🎨 <b>Monte o seu combo</b>', '',
  'Envie a skin e os itens que quiser, separados por <code>|</code>:',
  '<code>/combo Ninja | Lâminas do Ninja | Katanas Duplas</code>', '',
  'O que faltar entre acessório, picareta, asa-delta e envelopamento eu completo. O mascote só entra se você pedir.',
  '💎 Membros do Clubinho podem publicar o combo no site do Elementário.',
].join('\n');

/** /combo: uma skin, quatro itens e um mascote opcional no modelo `skin_combo`. Todo combo gerado fica no histórico da equipe. */
@Injectable()
export class ComboService {
  constructor(private readonly images: ElementalImages) {}

  async create(session: Session): Promise<Reply> {
    if (!session.argument) return text(HELP);
    return this.show(session, await combosService.create(session.argument, origin(session)));
  }

  async shuffle(session: Session, comboId: string): Promise<Reply> {
    return this.show(session, await combosService.shuffle(comboId, origin(session)));
  }

  async publish(session: Session, comboId: string): Promise<Reply> {
    if (!await clubRightsService.isActive(session.userId)) {
      throw new Notice('💎 Publicar combos no site é exclusivo para membros do Clubinho Fortnite Brasil.');
    }
    await combosService.publish(comboId, session.userId);
    return answer('✅ Combo publicado! Ele aparece no site do Elementário em instantes, com o seu nome.', true, { replyMarkup: markup(await this.keyboard(session, comboId)) });
  }

  async unpublish(session: Session, comboId: string): Promise<Reply> {
    await combosService.unpublish(comboId, session.userId);
    return answer('Combo retirado do site.', false, { replyMarkup: markup(await this.keyboard(session, comboId)) });
  }

  private async show(session: Session, combo: Combo): Promise<Reply> {
    const caption = [
      `🎨 <b>${html(combo.name)}</b> · combo de ${self(session)}`, '',
      ...combo.items.filter((item) => item.slot !== 'outfit').map((item) => `▪️ ${SLOT_LABELS[item.slot]}: <b>${html(item.name)}</b>`),
    ].join('\n');
    const keyboard = buttons(session, combo);
    return await this.images.renderPublishedTemplate(session, 'skin_combo', 'combo', await combosService.payload(combo), { caption, keyboard })
      ?? text(caption, keyboard);
  }

  private async keyboard(session: Session, comboId: string): Promise<Keyboard> {
    return buttons(session, await combosService.own(comboId, session.userId));
  }
}

const origin = ({ userId, communityId, context }: Session) => ({ userId, communityId, botId: context.botId });

function buttons({ context }: Session, combo: Combo): Keyboard {
  const action = (name: string) => `cb_${name}_${combo.id}_${context.telegramUserId}`;
  return [
    ...(combo.items.some((item) => item.isAuto) ? [[button('🎲 Trocar os itens', action('mix'))]] : []),
    [combo.publishedAt ? button('🗑️ Tirar do site', action('del')) : button('💎 Publicar no site', action('pub'))],
  ];
}
