interface MemberPermissions {
  sendMessages: boolean; sendMedia: boolean; sendStickers: boolean; sendPolls: boolean;
  embedLinks: boolean; addUsers: boolean; pinMessages: boolean; changeInfo: boolean;
}

/** Mesma estrutura do schema ModerationConfig do OpenAPI. */
export interface ModerationConfig {
  rulesCheck: { status: boolean; action: 'mute' | 'none' };
  gifs: { status: boolean; count: number; time: number };
  autoDetection: { russian: { status: boolean }; arabic: { status: boolean }; oriental: { status: boolean }; globalAction: 'ban' | 'mute' | 'delete' };
  /** Palavras barradas no perfil da pessoa: ao entrar e a cada mensagem. `notify` só avisa no log. */
  profileCheck: { status: boolean; firstName: boolean; lastName: boolean; bio: boolean; words: string[]; action: 'ban' | 'mute' | 'notify' };
  permissions: Record<'general' | 'newMembers' | 'nightMode' | 'restricted', MemberPermissions>;
  punishments: {
    warnLimit: number; banType: 'permanente' | 'temporario'; banTimeHours: number;
    preWarnAction: 'nada' | 'silenciar_perm' | 'silenciar_temp'; preWarnTimeHours: number;
  };
  messages: Record<'welcome' | 'welcomeNight' | 'leave' | 'warn' | 'ban' | 'open' | 'close', string>;
  /** `media` é a imagem da biblioteca ou o arquivo enviado ao bot; vazio não envia mídia. `deleteNative` apaga o aviso de entrada do Telegram. */
  welcome: { status: boolean; deletePrevious: boolean; deleteNative: boolean; mediaType: 'photo' | 'video' | 'animation'; media: string };
  nightMode: { status: boolean; start: string; end: string };
  /** Membros do Clubinho decidem um banimento. `votes` não conta quem pediu. */
  banVote: { status: boolean; minutes: number; votes: number };
  buttons: { text: string; url: string }[];
  topics: { id: number; name: string; status: 'open' | 'close' }[];
}

const permissions = (allowed: Partial<MemberPermissions>): MemberPermissions => ({
  sendMessages: false, sendMedia: false, sendStickers: false, sendPolls: false,
  embedLinks: false, addUsers: false, pinMessages: false, changeInfo: false, ...allowed,
});

/** Padrão de um grupo recém-ligado. As variáveis {{...}} são resolvidas pelo gateway. */
export const DEFAULT_MODERATION_CONFIG: ModerationConfig = {
  rulesCheck: { status: false, action: 'mute' },
  gifs: { status: false, count: 3, time: 5 },
  autoDetection: { russian: { status: true }, arabic: { status: true }, oriental: { status: true }, globalAction: 'ban' },
  profileCheck: { status: false, firstName: true, lastName: true, bio: true, words: [], action: 'ban' },
  permissions: {
    general: permissions({ sendMessages: true, sendMedia: true, sendStickers: true, sendPolls: true, embedLinks: true }),
    newMembers: permissions({ sendMessages: true }),
    nightMode: permissions({}),
    restricted: permissions({}),
  },
  punishments: { warnLimit: 3, banType: 'permanente', banTimeHours: 24, preWarnAction: 'nada', preWarnTimeHours: 1 },
  messages: {
    welcome: 'Ei, {{username}} você acaba de entrar no ônibus de batalha 🚌. \nEstamos nos aproximando da ilha, fale com o motorista no @BattleBusBot para entrar no esquadrão! \nNão se esqueça de ler as regras e entrar no canal de notícias. Qualquer dúvida chame os admins.',
    welcomeNight: 'Ei, {{username}} 🌙✨\nO ônibus de batalha já descansou por hoje 🚌💤. Entre {{start}} e {{end}} é hora de recarregar as energias para a próxima partida!\n\nNão se esqueça de conferir as regras e dar uma passada no canal de notícias antes de dormir. Qualquer dúvida, os admins estão por aqui.',
    leave: '',
    warn: '⚠️ {{username}} recebeu uma advertência ({{warns}}/{{limit}}).\nMotivo: {{reason}}',
    ban: '{{username}} jogou contra si mesmo e não faz mais parte do ônibus de batalha.',
    open: '🚌 O ônibus de batalha voltou a rodar! O grupo está aberto, boas partidas.',
    close: '🚌💤 O ônibus de batalha encerrou as atividades por hoje!\nA partir das {{start}}, o grupo entra em modo fechado para recarregar as energias antes da próxima partida e volta às {{end}}.\n\n👑 Exceção: membros do Clubinho FNBR não precisam ir descansar com o ônibus e podem continuar ativos normalmente.',
  },
  welcome: { status: true, deletePrevious: true, deleteNative: true, mediaType: 'photo', media: '' },
  nightMode: { status: false, start: '00:30', end: '05:30' },
  banVote: { status: false, minutes: 10, votes: 3 },
  buttons: [
    { text: '👑Clubinho FNBR👑', url: 'https://t.me/CentralFortnite/49' },
    { text: '⚠️REGRAS⚠️', url: 'https://t.me/regrasfnbr' },
    { text: '🗞Notícias e Vazamentos❗️', url: 'https://t.me/brasilfortnite' },
  ],
  topics: [],
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Aplica sobre a base só as chaves que ela conhece e que têm o mesmo tipo. */
function applyKnown(base: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(base).map(([key, current]) => {
    const next = changes[key];
    if (isObject(current)) return [key, isObject(next) ? applyKnown(current, next) : current];
    const sameType = next !== null && typeof next === typeof current && Array.isArray(next) === Array.isArray(current);
    return [key, sameType ? next : current];
  }));
}

export function moderationConfig(stored: unknown, changes: unknown = {}): ModerationConfig {
  const complete = applyKnown(DEFAULT_MODERATION_CONFIG as unknown as Record<string, unknown>, isObject(stored) ? stored : {});
  return applyKnown(complete, isObject(changes) ? changes : {}) as unknown as ModerationConfig;
}
