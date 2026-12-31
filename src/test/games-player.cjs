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
