import { GameRun, METRE, SECRET } from './engine';

/** Até onde uma corrida chegou no caminho do segredo. `height` só existe para quem começou a subir. */
export interface SecretProgress { gates: number; height: number | null }

/** Acompanha uma corrida que está sendo refeita. O motor só diz se a pessoa entrou e se chegou: a sequência de portais é um campo interno dele. */
export function trackSecret(): { each: (run: GameRun) => void; read: () => SecretProgress } {
  let [gates, height] = [0, -1];
  return {
    each(run) {
      if (run.secret === SECRET.none || height < 0) gates = Math.max(gates, Number(Reflect.get(run, 'streak')) || 0);
      if (run.climb) height = Math.max(height, run.climb.height);
    },
    read: () => ({ gates, height: height < 0 ? null : Math.round(height / METRE) }),
  };
}
