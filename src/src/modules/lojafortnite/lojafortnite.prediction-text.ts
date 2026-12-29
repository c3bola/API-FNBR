import { html } from '../fortme/fortme.session';
import { panelTexts } from '../fortme/command-dispatcher';
import { responseOf } from '../fortme/fortme.session';
import { blockingIssues, extractButtons, fill, Values } from '../resources/command-response';
import { daysLabel } from './lojafortnite.render';
import { LOJAFORTNITE_RESPONSES } from './lojafortnite.responses';
import { Prediction, Score } from './prediction.service';
import { brDate } from './shop.offers';

const percent = (value: number) => `${(value * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

export function accuracy(score: Score | null): string {
  if (!score?.weeks) return 'Ainda não há previsões conferidas.';
  return `${percent(score.weekRate)} dos palpites voltaram em até 7 dias (por sorteio seriam ${percent(score.weekChance)}). Na própria noite, ${percent(score.nightRate)}.`;
}

export const scoreValues = (score: Score): Values => ({
  period: `Últimas ${score.nights} noites`, nights_with_hit: `${score.nightsWithHit} de ${score.nights}`, night_rate: percent(score.nightRate), night_chance: percent(score.nightChance),
  weeks_with_hit: `${score.weeksWithHit} de ${score.weeks}`, week_rate: percent(score.weekRate), week_chance: percent(score.weekChance),
  note: score.isSimulated ? 'ℹ️ <i>Ainda é uma simulação: refiz as previsões do passado só com o que se sabia em cada dia. As de verdade entram aqui depois da primeira semana.</i>' : '',
});

export const predictionValues = (prediction: Prediction, score: Score | null): Values => ({
  date: brDate(prediction.shopDate), accuracy: accuracy(score),
  items: prediction.items.map(({ name, daysAway }, index) => `${index + 1}. <b>${html(name)}</b> — fora há ${daysLabel(daysAway)}`).join('\n'),
});

export const resultValues = (prediction: Prediction, score: Score | null, hour: number): Values => ({
  date: brDate(prediction.shopDate), accuracy: accuracy(score), hour,
  hits: prediction.hitsNight ? `Acertei <b>${prediction.hitsNight} de ${prediction.items.length}</b> na noite.` : 'Nenhum palpite voltou na noite.',
  items: prediction.items.map(({ name, returnedOn }) => returnedOn === prediction.shopDate ? `✅ <b>${html(name)}</b> — voltou na noite`
    : returnedOn ? `☑️ <b>${html(name)}</b> — voltou em ${brDate(returnedOn).slice(0, 5)}` : `▫️ ${html(name)}`).join('\n'),
});

/** O mesmo texto do comando, com o que foi escrito no painel, para as publicações sem ninguém pedindo. */
async function commandText(botId: string, key: string, values: Values): Promise<string> {
  const { command, variant } = responseOf(LOJAFORTNITE_RESPONSES, key);
  const saved = (await panelTexts(botId))[command];
  const template = (variant.code === 'main' ? saved?.text : saved?.variants?.[variant.code])?.trim();
  const custom = template && fill(extractButtons(template).text, values);
  return custom && !blockingIssues(custom, true).length ? custom : fill(variant.defaultText, values);
}

export const predictionText = (botId: string, prediction: Prediction, score: Score | null) => commandText(botId, 'previsao', predictionValues(prediction, score));
export const resultText = (botId: string, prediction: Prediction, score: Score | null, hour: number) => commandText(botId, 'previsao/checked', resultValues(prediction, score, hour));
