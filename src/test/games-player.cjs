// Joga a corrida infinita como uma pessoa: pula perto do perigo, com erro, e usa o segundo pulo quando vai cair. Usado pelos testes dos jogos.
const { GameRun } = require('../dist/modules/games/engine.js');

/** Sorteio com semente, para o teste ser sempre o mesmo. */
function chance(seed) {
  let state = seed;
  const random = () => { state = (state * 48271) % 2147483647; return state / 2147483647; };
  return () => random() + random() + random() + random() - 2;
}

/** `error` em instantes de 1/60 s: zero é um robô perfeito. */
module.exports.playAs = function playAs(rules, seed, error, maxTicks) {
  const run = new GameRun(rules, seed);
  const inputs = [];
  const miss = chance((seed % 2147483646) + 1);
  let [isHolding, releaseAt, aim, wait] = [false, 0, 9, 0];
  const toggle = () => { inputs.push(run.tick); run.toggle(); isHolding = !isHolding; };
  while (!run.isDead && run.tick < maxTicks) {
    if (isHolding && run.tick >= releaseAt) toggle();
    if (!isHolding && wait-- <= 0) {
      const speed = run.speedAt(run.x);
      if (run.isGrounded) {
        let near = Infinity;
        for (const { x, width } of run.platforms) if (x - 20 <= run.x && x + width > run.x) near = x + width;
        for (const { x, isGone } of run.hazards) if (!isGone && x > run.x && x < near) near = x - 20;
        if ((near - run.x) / speed <= aim) {
          toggle();
          releaseAt = run.tick + Math.max(2, Math.round(16 + error * miss()));
          aim = Math.max(2, 9 + error * miss());
          wait = 6;
        }
      } else if (run.vy > 4 && !landsWell(run, speed)) {
        toggle();
        releaseAt = run.tick + 14 + Math.round(Math.abs(error * miss()));
        wait = 10;
      }
    }
    run.step();
    run.events.length = 0;
  }
  return { inputs, result: run.result(), run };
};

function landsWell(run, speed) {
  let { x, y, vy } = run;
  while (y <= 700) {
    vy += 0.75;
    const before = y;
    y += vy;
    x += speed;
    if (run.platforms.some((item) => item.x < x + 14 && item.x + item.width > x - 14 && before <= item.y && y >= item.y)) {
      return !run.hazards.some((hazard) => !hazard.isGone && hazard.x < x + 40 && hazard.x + hazard.width > x - 30);
    }
  }
  return false;
}
