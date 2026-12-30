/** Quantos cards diferentes abrem cada nível do álbum. Só cresce: um nível vale o mesmo para todos, e as skins novas do jogo não o fazem cair. */
const LEVELS: { name: string; at: number }[] = [
  { name: 'Novato', at: 0 }, { name: 'Iniciante', at: 10 }, { name: 'Explorador', at: 25 }, { name: 'Caçador de skins', at: 50 }, { name: 'Colecionador', at: 100 },
  { name: 'Especialista', at: 200 }, { name: 'Veterano', at: 350 }, { name: 'Elite', at: 600 }, { name: 'Mestre', at: 1000 }, { name: 'Grão-mestre', at: 1500 },
];

/** O nível de um álbum com `cards` cards diferentes, contando os que já saíram dos pacotinhos. */
export function albumLevel(cards: number) {
  const level = LEVELS.filter(({ at }) => cards >= at).length;
  const { name, at } = LEVELS[level - 1];
  return { level, name, levels: LEVELS.length, from: at, next: LEVELS[level] ?? null };
}
