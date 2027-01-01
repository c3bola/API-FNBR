import { Coin, coinName, COINS } from './fortcards.config';
import { Quest } from './fortcards.quests';

type Rewarded = Pick<Quest, 'rewardCoin' | 'rewardAmount' | 'firstCount' | 'firstLeft' | 'firstCoin' | 'firstAmount'> & { isFirst?: boolean };

const plain = (coin: Coin, amount: number): string => `${amount.toLocaleString('pt-BR')} ${coinName(coin, amount)}`;
const people = (count: number): string => count === 1 ? 'a primeira pessoa' : `as ${count.toLocaleString('pt-BR')} primeiras pessoas`;

/** Para quem acabou de levar o prêmio dos primeiros. Vazio para os demais. */
export const firstText = ({ isFirst, firstCount }: Rewarded): string =>
  !isFirst ? '' : firstCount === 1 ? '🏆 Você foi a primeira pessoa!' : `🏆 Você ficou entre ${people(firstCount)}!`;

/** O que a missão paga, com o prêmio dos primeiros enquanto ainda houver algum. Quem já levou o dele vê só o que recebeu. */
export function rewardText(quest: Rewarded): string {
  const { rewardCoin, rewardAmount, firstCount, firstLeft, firstCoin, firstAmount, isFirst } = quest;
  const common = rewardAmount ? `${COINS[rewardCoin].icon} ${plain(rewardCoin, rewardAmount)}` : '';
  if (isFirst || !firstLeft) return common;
  const left = firstLeft < firstCount ? ` (${firstLeft === 1 ? 'resta 1' : `restam ${firstLeft.toLocaleString('pt-BR')}`})` : '';
  return `🏆 ${COINS[firstCoin].icon} ${plain(firstCoin, firstAmount)} para ${people(firstCount)}${left}${common ? `, e ${common} para as demais` : ''}`;
}

/** O que o site recebe. */
export const firstReward = ({ firstCount, firstLeft, firstCoin, firstAmount }: Rewarded) => firstCount ? { coin: firstCoin, amount: firstAmount, total: firstCount, left: firstLeft } : null;
