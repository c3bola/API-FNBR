export type GameDevice = 'mobile' | 'desktop';
/** Como a tela estava durante a corrida, pelo que a página diz. `mixed`: foi virada no meio. Deitada, ela mostra mais da pista. */
export type GameOrientation = 'portrait' | 'landscape' | 'mixed';

const PHONE = /Android|iPhone|iPad|iPod|Mobile/i;
const COMPUTER = /Windows NT|CrOS|Macintosh|X11/i;
/** Um iPad se apresenta como Macintosh, e um Android no modo “site para computador”, como X11: nesses, vale o que a página diz. */
const AMBIGUOUS = /Macintosh|X11/i;

/**
 * Em que aparelho a pessoa joga. A página diz, e o `User-Agent` confere. Quem forja os dois passa: serve para separar os rankings, e não como prova.
 * Uma página de antes desta informação não a manda, e vale só o `User-Agent`.
 */
export function deviceOf(told: GameDevice | undefined, agent = ''): GameDevice | null {
  const [isPhone, isComputer] = [PHONE.test(agent), COMPUTER.test(agent)];
  if (told === 'desktop' || (isComputer && !isPhone && (!told || !AMBIGUOUS.test(agent)))) return 'desktop';
  return told ?? (isPhone ? 'mobile' : null);
}
