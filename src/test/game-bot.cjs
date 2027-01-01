// Um jogador que olha adiante: serve para saber se a pista sempre tem saída, e para gravar as demonstrações do guia do jogo.
const STEP = 5;
const LOOK = 130;

/** Cópia para experimentar. Ela nunca constrói pista nova: o sorteio é do original. */
function copy(run) {
  const other = Object.assign(Object.create(Object.getPrototypeOf(run)), run);
  for (const key of ['platforms', 'hazards', 'coins', 'elementals', 'prizes', 'letters', 'props', 'gates', 'gears']) if (run[key]) other[key] = run[key].map((item) => ({ ...item }));
  other.floor = run.floor ? other.platforms[run.platforms.indexOf(run.floor)] ?? null : null;
  // As partidas de antes das letras não têm estes.
  if (run.invaded) { other.invaded = [...run.invaded]; other.stretches = [...run.stretches]; other.chase = run.chase && { ...run.chase }; }
  other.power = [...run.power]; other.captured = [...run.captured]; if (run.found) other.found = [...run.found]; other.leads = [];
  if (run.gear) other.gear = { ...run.gear };
  other.events = [];
  other.fill = () => {};
  return other;
}

const advance = (run, ticks) => { for (let index = 0; index < ticks && !run.isDead; index += 1) { run.step(); run.events.length = 0; } };

const canSlide = (run) => run.slide && run.isGrounded && !run.dash && !run.dashWait && run.hazards.some(({ kind, x }) => kind === 'bar' && x > run.x && x < run.x + 260);

/** Procura uma sequência de toques que chegue viva a `LOOK` instantes. Devolve o primeiro passo dela, ou nulo. */
function plan(run, depth, isHeld, budget) {
  if (run.isDead || budget.left <= 0) return null;
  if (depth <= 0) return [];
  budget.left -= 1;
  const canPress = !isHeld && (run.isGrounded || run.jumps < 2);
  // No chão e sem perigo, seguir é o normal; no ar, segurar vem antes de soltar.
  const options = isHeld ? ['hold', 'release'] : canPress && run.isGrounded ? ['none', 'press'] : canPress ? ['none', 'press'] : ['none'];
  // Assim que a barra chega perto, e não no último instante: quem olha vê o corpo já embaixo dela.
  if (canSlide(run)) options.unshift('slide');
  for (const option of options) {
    const next = copy(run);
    if (option === 'press') next.press();
    else if (option === 'release') next.release();
    else if (option === 'slide') next.slide();
    advance(next, STEP);
    const rest = plan(next, depth - STEP, option === 'press' || option === 'hold' || (option === 'slide' && isHeld), budget);
    if (rest) return [option, ...rest];
  }
  return null;
}

/** A quantos instantes está o fim do chão ou o próximo perigo. */
function ahead(run) {
  let near = Infinity;
  for (const { x, width } of run.platforms) if (x <= run.x && x + width > run.x) near = x + width;
  for (const { x, isGone } of run.hazards) if (!isGone && x > run.x && x < near) near = x;
  return (near - run.x) / run.speedAt(run.x);
}

/**
 * Joga até `ticks` ou até morrer. Devolve a partida e os toques, no formato que a API confere.
 * Sem `person`, só pula quando não dá mais para esperar. Com ela, pula a uma distância que varia `error` instantes, sempre que o plano deixar; `isTidy` solta o toque ao cair.
 */
function play(run, ticks, person = null) {
  const inputs = [];
  let isHeld = false;
  let steps = [];
  let aim = 10;
  let flights = 0;
  const next = () => { aim = person ? Math.max(3, 10 + person.error * (person.random() + person.random() - 0.7) * 3) : 10; };
  next();
  while (run.tick < ticks && !run.isDead) {
    // Refaz o plano a cada poucos passos: o que apareceu na tela depois pode mudar a escolha.
    if (steps.length < LOOK / STEP - 6) steps = plan(run, LOOK, isHeld, { left: 6000 }) ?? steps;
    // Quem solta ao cair fica livre para pular do chão de novo. Sem isto, só solta quando o plano precisa.
    if (person?.isTidy && run.isGrounded && isHeld) { inputs.push(run.tick); run.release(); isHeld = false; steps = plan(run, LOOK, false, { left: 6000 }) ?? []; }
    // De vez em quando, um pulo duplo só porque dá: é o que o guia mostra.
    if (person?.flair && !run.isGrounded && run.jumps === 1 && run.vy > -2 && run.vy < 3 && flights % person.flair === 0) {
      const twice = copy(run);
      if (isHeld) twice.release();
      twice.press();
      advance(twice, 1);
      const rest = plan(twice, LOOK, true, { left: 3000 });
      if (rest) { if (isHeld) { inputs.push(run.tick); run.release(); } inputs.push(run.tick); run.press(); isHeld = true; steps = rest; flights += 1; advance(run, 1); continue; }
    }
    if (person && run.isGrounded && !isHeld && steps[0] !== 'press' && ahead(run) <= aim) {
      const early = copy(run);
      early.press();
      advance(early, 1);
      const rest = plan(early, LOOK, true, { left: person.budget ?? 1500 });
      if (rest) { inputs.push(run.tick); run.press(); isHeld = true; steps = rest; flights += 1; next(); advance(run, 1); continue; }
    }
    const option = steps[0] ?? 'none';
    // O deslize do instante t é gravado como -t - 1.
    if (option === 'slide') { inputs.push(-run.tick - 1); run.slide(); }
    if (option === 'press') { inputs.push(run.tick); run.press(); isHeld = true; next(); } else if (option === 'release') { inputs.push(run.tick); run.release(); isHeld = false; }
    // Um instante por vez enquanto o perigo está perto, para pular na distância escolhida; o plano anda de `STEP` em `STEP`.
    if (person && option === 'none' && run.isGrounded && ahead(run) - STEP < aim && ahead(run) > aim) { advance(run, 1); steps = plan(run, LOOK, isHeld, { left: 6000 }) ?? steps; continue; }
    steps.shift();
    advance(run, STEP);
  }
  return { run, inputs };
}

module.exports = { play };
