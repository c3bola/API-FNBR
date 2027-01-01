// Joga a corrida infinita como uma pessoa: vê o perigo, pula com folga e erra um pouco o instante. Usado pelos testes dos jogos.
const { GameRun } = require('../dist/modules/games/engine.js');
const { play } = require('./game-bot.cjs');

/** Sorteio com semente, para o teste ser sempre o mesmo. */
function chance(seed) {
  let state = seed;
  return () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
}

/** `error` em instantes de 1/60 s. */
module.exports.playAs = function playAs(rules, seed, error, maxTicks, rivals = []) {
  const { run, inputs } = play(new GameRun(rules, seed, undefined, rivals), maxTicks, { error, random: chance((seed % 2147483646) + 1) });
  return { inputs, result: run.result(), run };
};

/** Atravessa os portais no ar e deslizando, como pede o segredo, até `gates` deles. `skip` passa por um deles correndo. Dentro da subida, desvia do que já está caindo. */
module.exports.seek = function seek(rules, seed, maxTicks, { skip = -1, isLost = false } = {}) {
  const run = new GameRun(rules, seed);
  const inputs = [];
  let isHeld = false;
  const set = (hold) => { if (hold !== isHeld) { inputs.push(run.tick); if (hold) run.press(); else run.release(); isHeld = hold; } };
  let [passed, steps] = [0, []];
  while (!run.isDead && run.tick < maxTicks) {
    if (run.climb) { if (!isLost && !run.climb.top && run.tick % 6 === 0) set(dodge(run)); } else {
      const gate = run.gates.find(({ isGone }) => !isGone);
      const left = gate ? (gate.x - run.x) / run.speedAt(run.x) : Infinity;
      const isWanted = run.secret === 0 && passed !== skip;
      if (isWanted && run.isGrounded && left < 22 && left > 14) { set(false); set(true); } else if (isWanted && !run.isGrounded && left < 12 && left > 0) { const { tick } = run; if (run.slide()) inputs.push(-tick - 1); } else if (isHeld && run.airTicks > 12) set(false);
      else if (run.isGrounded && !isHeld) {
        const edge = Math.min(...run.platforms.filter(({ x, width }) => x <= run.x && x + width > run.x).map(({ x, width }) => x + width));
        if ((edge - run.x) / run.speedAt(run.x) <= 6) set(true);
      } else if (!isHeld && run.vy > 4 && !landsWell(run)) set(true);
    }
    run.step();
    passed += run.events.filter(({ type }) => type === 'stage').length;
    steps.push(...run.events.map(({ type }) => type));
    run.events.length = 0;
  }
  return { inputs, result: run.result(), run, events: steps };
};

/** Direita ou não: a primeira escolha que chega viva ao fim da busca, sem contar com o que ainda não foi jogado. */
function dodge(run) {
  const copy = (from) => Object.assign(Object.create(Object.getPrototypeOf(from)), from, { events: [], hurl() {}, climb: { ...from.climb, host: { ...from.climb.host }, drops: from.climb.drops.map((item) => ({ ...item })) } });
  const budget = { left: 900 };
  const lives = (from, hold, depth) => {
    if (budget.left-- <= 0) return false;
    const next = copy(from);
    next.isHolding = hold;
    for (let index = 0; index < 10 && !next.isDead && !next.climb.top; index += 1) { next.phaseTick += 1; next.ascend(); }
    return !next.isDead && (depth <= 10 || next.climb.top > 0 || lives(next, hold, depth - 10) || lives(next, !hold, depth - 10));
  };
  const usual = Math.abs(run.climb.x) > 120 ? run.climb.x < 0 : run.isHolding;
  return lives(run, usual, 110) ? usual : lives(run, !usual, 110) ? !usual : usual;
}

module.exports.seek.dodge = dodge;

/** Um robô simples: pula sempre à mesma distância do perigo e usa o segundo pulo quando vai cair no vazio. */
module.exports.robot = function robot(rules, seed, maxTicks, rivals = []) {
  const run = new GameRun(rules, seed, undefined, rivals);
  const inputs = [];
  const toggle = () => { inputs.push(run.tick); run.toggle(); };
  let releaseAt = 0;
  while (!run.isDead && run.tick < maxTicks) {
    if (inputs.length % 2) { if (run.tick >= releaseAt) toggle(); } else if (run.isGrounded) {
      let near = Infinity;
      for (const { x, width } of run.platforms) if (x <= run.x && x + width > run.x) near = x + width;
      for (const { x, isGone } of run.hazards) if (!isGone && x > run.x && x < near) near = x;
      if ((near - run.x) / run.speedAt(run.x) <= 6) { toggle(); releaseAt = run.tick + 16; }
    } else if (run.vy > 4 && !landsWell(run)) { toggle(); releaseAt = run.tick + 14; }
    run.step();
    run.events.length = 0;
  }
  return { inputs, result: run.result(), run };
};

function landsWell(run) {
  let { x, y, vy } = run;
  while (y <= 700) {
    vy += run.gravityAt(x);
    const before = y;
    y += vy;
    x += run.speedAt(x);
    if (run.platforms.some((item) => item.x < x + 14 && item.x + item.width > x - 14 && before <= item.y && y >= item.y)) return true;
  }
  return false;
}
