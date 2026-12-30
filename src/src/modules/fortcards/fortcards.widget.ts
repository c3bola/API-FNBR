import { pool } from '../../infra/database/postgres.config';
import { html } from '../fortme/fortme.session';
import { receiverOf } from './fortcards.audiences';
import { Card, cardRarity } from './fortcards.cards';
import { drawCard } from './fortcards.draw';
import { fortcardsPacks, normalizePack, packBonus, PackAnimation, PackDesign, packPlay, PackPlay, packTier } from './fortcards.packs';
import { rarityStyle } from './fortcards.rarities';

export const MAX_WIDGET_CARDS = 6;
/** Altura do widget no Telegram, que aceita de 50 a 600. */
export const WIDGET_HEIGHT = 520;

/** `top`: as cores da aba, da esquerda para a direita. `art`: a estampa do corpo. */
interface Look { top: string[]; body: string; edge: string; crimp: string; text: string; brand: string; notch: string; sparks: string[]; art: string }
const box = 'position:absolute;top:0;left:0;width:100%;height:100%';
const svg = (content: string, fields = '') => `<svg viewBox="0 0 214 276" style="${box}" fill="none" stroke-width="1.8" ${fields}>${content}</svg>`;
const wave = (y: number, color = '') => `<path d="M0 ${y}Q55 ${y - 27} 110 ${y + 5}T214 ${y - 5}"${color && ` stroke="${color}"`}/>`;

/**
 * Os pacotinhos do site (`fortcards-site`, `shared/packs/pack-art.ts` e `styles/tokens.css`), refeitos com o que o Telegram desenha em um
 * widget: sem `clip-path`, 3D, fontes nem arquivos de fora. Um pacotinho novo lá precisa entrar aqui.
 */
const LOOKS: Record<PackDesign, Look> = {
  classic: {
    top: ['#008c7d', '#00e5cc', '#008c7d'], body: 'linear-gradient(160deg,#102024,#071013)', edge: 'rgba(0,229,204,.35)', crimp: '#00b8a3', text: '#fff', brand: '#00e5cc', notch: '#fff', sparks: ['#00e5cc', '#fff', '#5eead4'],
    art: `<p style="${box};background:linear-gradient(135deg,#00e5cc 11%,transparent 11.5%),linear-gradient(225deg,#00e5cc 11%,transparent 11.5%),linear-gradient(45deg,#00e5cc 14%,transparent 14.5%),linear-gradient(315deg,#00e5cc 14%,transparent 14.5%)"></p>`
      + '<p style="position:absolute;top:50px;left:20px;width:170px;height:170px;transform:rotate(45deg);border:2px solid rgba(0,229,204,.55);background:radial-gradient(circle,rgba(0,229,204,.14),transparent 70%)"></p>' },
  waves: {
    top: ['#00b8a3', '#5efce8', '#00b8a3'], body: 'linear-gradient(#62ffe9,#00e5cc 48%,#00b3a4)', edge: 'rgba(255,255,255,.45)', crimp: '#008c7d', text: '#07191c', brand: '#0a2e33', notch: '#07191c', sparks: ['#62ffe9', '#fff', '#0d9488'],
    art: svg([40, 62, 210, 232].map((y) => wave(y)).join('') + [84, 254].map((y) => wave(y, 'rgba(10,46,51,.45)')).join(''), 'stroke="rgba(255,255,255,.45)"') },
  diagonal: {
    top: ['#007569', '#00e5cc', '#007569'], body: 'linear-gradient(160deg,#0c181d,#091216)', edge: 'rgba(0,229,204,.35)', crimp: '#00a896', text: '#fff', brand: '#00e5cc', notch: '#fff', sparks: ['#00e5cc', '#fff', '#14b8a6'],
    art: `<p style="${box};background:linear-gradient(162deg,transparent 18%,#00e5cc 18% 27%,transparent 27% 31%,rgba(0,229,204,.35) 31% 34%,transparent 34% 62%,#00e5cc 62% 75%,transparent 75% 80%,#fff 80% 83%,transparent 83% 86%,#00e5cc 86% 94%,transparent 94%)"></p>` },
  prism: {
    top: ['#c4b5fd', '#e0f2fe', '#93c5fd', '#e9d5ff'], body: 'linear-gradient(135deg,#f5f3ff,#cffafe 42%,#dbeafe 72%,#f3e8ff)', edge: 'rgba(255,255,255,.9)', crimp: '#c4b5fd', text: '#0f172a', brand: '#0d9488', notch: '#334155', sparks: ['#c084fc', '#a5f3fc', '#f472b6'],
    art: svg('<path d="M107 46l83 46v92l-83 46l-83-46V92z" stroke="rgba(167,139,250,.6)" stroke-width="5" fill="rgba(255,255,255,.7)"/>') },
  orbit: {
    top: ['#1e1b4b', '#3730a3', '#1e1b4b'], body: 'radial-gradient(circle at 50% 42%,#1d4ed8,#1e1b4b 58%,#090d24)', edge: 'rgba(56,189,248,.35)', crimp: '#172554', text: '#fff', brand: '#00e5cc', notch: '#fff', sparks: ['#38bdf8', '#818cf8', '#fff'],
    art: svg('<ellipse cx="107" cy="135" rx="108" ry="38" transform="rotate(-18 107 135)" stroke="rgba(125,211,252,.55)"/><ellipse cx="107" cy="135" rx="92" ry="52" transform="rotate(22 107 135)" stroke="rgba(0,229,204,.35)"/><path d="M34 48h0M176 40h0M188 108h0M28 212h0M164 236h0" stroke="#e0f2fe" stroke-width="4" stroke-linecap="round"/>') },
};

const color = (value: string, usual: string) => /^#[\da-f]{3,8}$/i.test(value) ? value : usual;
/** Nomes longos gastariam os bytes de que a animação precisa. */
const short = (name: string) => name.length > 26 ? `${name.slice(0, 25)}…` : name;

/** A frente de um card. O widget não baixa imagens e o código inteiro tem 4 KB, então a skin aparece como silhueta, com as cores da raridade. */
function front(card: Card): string {
  const { seal, base, deep, glow } = rarityStyle(cardRarity(card));
  return `<div class="c" style="--g:${color(glow, '#00e5cc')};--a:${color(base, '#2a3b40')};--d:${color(deep, '#0c1416')}"><div class="i"><div class="v"><b>F</b><b>C</b></div>`
    + `<div class="f"><s>${html(seal)}</s><svg viewBox="0 0 60 60"><path d="M30 6a12 12 0 0 1 0 26a12 12 0 0 1 0-26M6 60c0-17 9-25 24-25s24 8 24 25z"/></svg><b>${html(short(card.name))}</b><u>#${card.id}</u></div></div></div>`;
}

const MOVES = (power: number) => [0, -4, 4, -6, 6, -7, 7, -4, 0].map((move, index) =>
  `${index * 7.5}%{transform:translateX(${Math.round((move * power) / 6) / 10}px) rotate(${Math.round((move * power) / 9.5) / 10}deg)}`).join('');

/** O roteiro do site: o pacotinho sobe, sacode, rasga no toque ou sozinho, os cards saem de costas e se viram. */
const SCRIPT = `const Q=q=>[...document.querySelectorAll(q)],[S,P,H,T,B,X,K]=['#s','#p','#h','#t','#b','#x','#k'].map(q=>Q(q)[0]),C=Q('.c'),N=C.length,m=(N-1)/2,L=localStorage;
let on,ok,tm=[],W;
const at=(t,f)=>tm.push(setTimeout(f,t)),go=(e,v,t,z,d)=>{e.style.transition=t?'transform '+t+'ms '+(z||'ease-out')+' '+(d||0)+'ms':'none';e.style.transform=v},up='cubic-bezier(.3,1.25,.5,1)';
const size=()=>{W=S.offsetWidth||320;let c=O.fan?1:N<3?N:N==4?2:3,r=Math.ceil(N/c);if(O.fan)r=1;let w=O.fan?Math.min(190,W*.44):Math.min(210,(W-24-(c-1)*10)/c,((O.h-92)-(r-1)*12)/r/1.365);C.forEach(e=>{e.style.width=w+'px';e.style.height=w*1.365+'px';e.style.left=(W-w)/2+'px';e.style.fontSize=w/10+'px'});return{c,r,w}};
const pose=(x,y,a,s)=>'translate('+x+'px,'+y+'px) rotate('+a+'deg) scale('+s+')';
const end=(e,i,t)=>{let{c,r,w}=size(),h=w*1.365,x,y,a=0;if(O.fan){a=(i-m)*Math.min(9,36/N);x=(i-m)*(N>1?Math.min(w*.5,(W-w-50)/(N-1)):0);y=O.h/2-h/2+Math.abs(i-m)*7}else{let q=i/c|0,n=q<r-1?c:N-c*(r-1);x=(i%c-(n-1)/2)*(w+10);y=(O.h-r*h-(r-1)*12)/2+q*(h+12)}go(e,pose(x,y,a,1),t,up,t&&i*70)};
const done=()=>{ok=1;L.o=1;K.textContent='↻ Abrir de novo';go(X,'scale(1)',400,up)};
const turn=e=>{let i=e.firstChild;go(i,'scaleX(0)',150,'ease-in');at(160,()=>{e.classList.add('o');go(i,'scaleX(1)',220,up)})};
const still=()=>{go(P,'translateY(900px)');C.forEach((e,i)=>{e.style.visibility='visible';e.classList.add('o');end(e,i,0)});done()};
const tear=()=>{if(on)return;on=1;tm.forEach(clearTimeout);tm=[];if(O.calm)return still();H.style.animation='none';K.textContent='';let{w}=size(),k=O.k,cy=O.h/2+O.sink,t=m*7*O.sp*Math.PI/180,f=Math.min(k,(cy-14)/(113+262*O.up),(W/2-10)/(m*24*O.sp+91+298*Math.sin(t)));
go(P,pose(0,O.sink,0,f),340);go(T,'translate(130px,-90px) rotate(48deg) scale(0)',720);
Q('#z i').forEach(e=>go(e,pose(Math.random()*240-120,-30-Math.random()*130,Math.random()*300-150,0),900));
let s=182*f/w,h=w*1.365,y0=cy+11*f-h/2,r=O.rise,out=r?360+r:360;
C.forEach((e,i)=>go(e,pose(0,y0,0,s)));
at(350,()=>C.forEach((e,i)=>{e.style.visibility='visible';if(r){let a=(i-m)*7*O.sp,b=a*Math.PI/180,g=174*f;go(e,pose((i-m)*24*O.sp*f+g*Math.sin(b),y0-262*O.up*f+g-g*Math.cos(b),a,s),r*.7,up,N>1?i*r*.3/(N-1):0)}}));
at(Math.max(300,out+O.leave),()=>go(P,'translateY('+(O.h+200)+'px) rotate(9deg)',O.fall,'cubic-bezier(.5,0,.9,.6)'));
at(out,()=>C.forEach((e,i)=>end(e,i,500)));C.forEach((e,i)=>at(out+650+i*170,()=>turn(e)));at(out+900+N*170,done)};
const start=()=>{on=ok=0;L.o=0;tm.forEach(clearTimeout);tm=[];K.textContent='Toque para rasgar';go(X,'scale(0)');go(T,'none');Q('#z i').forEach(e=>go(e,'none'));C.forEach(e=>{e.style.visibility='hidden';e.classList.remove('o');go(e.firstChild,'none')});H.style.animation='none';go(P,pose(0,O.h,-8,O.k));S.offsetWidth;go(P,pose(0,O.y,0,O.k),O.enter,'cubic-bezier(.2,1.1,.4,1)');at(O.enter,()=>H.style.animation='');at(O.enter+O.wait,tear)};
O.calm=matchMedia('(prefers-reduced-motion:reduce)').matches;S.onclick=()=>ok?start():tear();addEventListener('resize',()=>{if(ok)C.forEach((e,i)=>end(e,i,0))});L.o==1?(on=1,still()):start()`;

export interface WidgetInput { design: PackDesign; timing: Omit<PackPlay, 'design'>; cards: Card[]; bonus?: { text: string; isMax: boolean }; isFan?: boolean }

/** O código do widget. Entra só o pacotinho escolhido, para caber nos 4096 bytes que o Telegram aceita depois de comprimir. */
export function widgetHtml({ design, timing, cards, bonus, isFan = false }: WidgetInput): string {
  const { top, body, edge, crimp, text, brand, notch, sparks, art } = LOOKS[design];
  const { enterMs, waitMs, riseMs, fallMs, leaveMs, shake, packSize, packY, sinkY, cardRise, cardSpread } = timing;
  const share = (value: number) => Math.round((WIDGET_HEIGHT * value) / 100);
  const options = {
    h: WIDGET_HEIGHT, k: Math.min(1.4, (1.1 * packSize) / 100), y: share(packY), sink: share(Math.min(26, Math.max(8, packY + sinkY))), up: cardRise / 100, sp: cardSpread / 100,
    enter: enterMs, wait: waitMs, rise: riseMs, fall: fallMs, leave: leaveMs, fan: isFan ? 1 : 0 };
  const pieces = Array.from({ length: Math.round((timing.sparks / 100) * 24) }, (_, index) =>
    `<i style="left:${(index * 53) % 200}px;background:${sparks[index % 3]}"></i>`).join('');
  return `<style>*{margin:0;box-sizing:border-box}#s{position:relative;height:${WIDGET_HEIGHT}px;overflow:hidden;background:radial-gradient(circle at 50% 45%,#1f3a3d,#0c1416 70%);font-family:system-ui;color:#fff;cursor:pointer;user-select:none}
#p{position:absolute;z-index:2;left:50%;top:50%;margin:-159px -107px;width:214px;height:318px;transform:translateY(900px)}#h{height:318px;animation:q 1.25s infinite}@keyframes q{${MOVES(shake)}to{transform:none}}
#t{position:absolute;z-index:2;top:0;width:214px;height:38px;transform-origin:0 100%}#t p,#m{position:absolute;left:0;width:100%;top:4px;height:30px;background:repeating-linear-gradient(90deg,rgba(0,0,0,.25) 0 4px,rgba(255,255,255,.16) 4px 7px)}#t b{position:absolute;top:12px;width:100%;text-align:center;font-size:9px;color:${notch}}
#b{position:absolute;top:32px;width:214px;height:276px;background:${body};border:solid ${edge};border-width:0 2px}#g{position:absolute;top:96px;width:100%;display:flex;justify-content:center}#g b,.v b{display:grid;place-items:center;width:44px;height:60px;border-radius:7px;font-size:32px;font-weight:800;background:#00e5cc;color:#0b1416;transform:rotate(-14deg) translateX(6px)}#g b+b,.v b+b{background:#11181c;color:#00e5cc;transform:rotate(7deg) translateX(-6px);border:2px solid rgba(255,255,255,.24)}
#n{position:absolute;top:172px;width:100%;text-align:center;font-size:20px;font-weight:800;color:${text}}#n em{font-style:normal;color:${brand}}#m{top:260px;height:16px;background-color:${crimp}}
#z{position:absolute;z-index:1;top:14px}#z i{position:absolute;width:8px;height:8px;border-radius:2px}
.c{position:absolute;z-index:1;top:0;visibility:hidden}.i,.v,.f{position:absolute;top:0;left:0;width:100%;height:100%;border-radius:1em}.v{display:flex;align-items:center;justify-content:center;background:linear-gradient(150deg,#223033,#0c1416 55%,#16302f);border:2px solid var(--g)}.v b{width:2.7em;height:3.7em;font-size:1em;border-radius:.4em}
.f{visibility:hidden;overflow:hidden;background:radial-gradient(circle at 50% 38%,var(--g),var(--a) 45%,var(--d));border:2px solid var(--g);text-align:center}.o .f{visibility:inherit}.o .v{visibility:hidden}.f svg{position:absolute;left:10%;bottom:22%;width:80%;fill:var(--d);fill-opacity:.75}.f s{position:absolute;z-index:1;top:.7em;left:0;width:100%;text-decoration:none;font-size:.9em;font-weight:800}.f b{position:absolute;left:0;bottom:0;width:100%;height:4em;padding:.4em .3em 0;font-size:.95em;line-height:1.1;background:rgba(0,0,0,.72)}.f u{position:absolute;left:0;bottom:.25em;width:100%;font-size:.8em;text-decoration:none;color:#b9d6d3}
#x,#k{position:absolute;z-index:3;left:0;width:100%;text-align:center;font-weight:800}#x{top:10px;font-size:22px;color:${bonus?.isMax ? '#ffd34d' : '#5efce8'};transform:scale(0)}#k{bottom:12px;font-size:14px}</style>
<div id="s">${cards.map(front).join('')}<div id="p"><div id="h"><div id="b"><div style="${box};overflow:hidden">${art}</div><div id="g"><b>F</b><b>C</b></div><div id="n">FORT<em>CARDS</em></div><div id="m"></div><svg viewBox="0 0 214 10" style="position:absolute;top:276px;left:-2px;width:214px" fill="${crimp}"><path d="M0 0H214${'l-10.7 10l-10.7-10'.repeat(10)}"/></svg></div>
<div id="t"><svg viewBox="0 0 214 38"><defs><linearGradient id="l">${top.map((stop, index) => `<stop offset="${Math.round((index / (top.length - 1)) * 100)}%" stop-color="${stop}"/>`).join('')}</linearGradient></defs><path fill="url(#l)" d="M0 4${'l10.7-4l10.7 4'.repeat(10)}V34${'l-10.7 4l-10.7-4'.repeat(10)}z"/></svg><p></p><b>▸ RASGAR ◂</b></div><div id="z">${pieces}</div></div></div><div id="x">${html(bonus?.text ?? '')}</div><div id="k"></div></div>
<script>const O=${JSON.stringify(options)};${SCRIPT}</script>`;
}

/** Um pacotinho de teste com os ajustes de agora: os cards são sorteados com as chances de verdade, sem gastar nem guardar nada. */
export async function packWidget(userId: string, amount: number): Promise<{ code: string; height: number; cards: Card[] }> {
  const [saved, receiver] = await Promise.all([fortcardsPacks.get(), receiverOf(userId)]);
  const cards: Card[] = [];
  for (let left = amount; left > 0; left -= 1) cards.push(await drawCard('coupon', receiver, pool));
  return { code: widgetHtml(widgetInput(saved, cards)), height: WIDGET_HEIGHT, cards };
}

/** O teste vale também com a animação desligada no site. */
export function widgetInput(saved: PackAnimation, cards: Card[]): WidgetInput {
  const range = { min: 1, max: MAX_WIDGET_CARDS };
  const animation = normalizePack({ ...saved, isEnabled: true });
  const { design, ...timing } = packPlay(animation, 'coupon', packTier(animation, cards.length, range))!;
  return { design, timing, cards, bonus: packBonus(animation, cards.length, range), isFan: animation.layout === 'fan' };
}
