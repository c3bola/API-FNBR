/** SQL: o @ da Twitch ligada à conta, com o nome atual do canal quando ele está conectado. */
export const twitchLogin = (userColumn: string) => `(SELECT LOWER(COALESCE(CASE WHEN s.status = 'connected' THEN s.login END, i.provider_data->>'username'))
  FROM iam.tb_user_identity i LEFT JOIN gamification.tb_fortcards_streamer s ON s.fk_id_user = i.fk_id_user
  WHERE i.fk_id_user = ${userColumn} AND i.provider = 'twitch' AND NOT COALESCE(s.is_blocked, FALSE) LIMIT 1)`;

/** SQL: o canal, para o perfil público. Só de quem ligou "Sou streamer" (`config.is_streamer`): ter a Twitch ligada não basta, e um canal bloqueado pela equipe não aparece. */
export const twitchUrl = (userColumn: string) => `CASE WHEN config.is_streamer THEN 'https://www.twitch.tv/' || ${twitchLogin(userColumn)} END`;

/** Um canal da Twitch guardado numa missão: `twitch:<ID do canal>`. Os do Telegram são `@usuario` ou o ID. */
export const TWITCH_CHAT = 'twitch:';
/** SQL: `chat` é um canal da Twitch. */
export const isTwitchChat = (chat: string) => `COALESCE(${chat} LIKE '${TWITCH_CHAT}%', FALSE)`;
const channelFrom = (chat: string) => `FROM gamification.tb_fortcards_streamer s WHERE s.twitch_id = SUBSTRING(${chat} FROM ${TWITCH_CHAT.length + 1})`;
export const twitchChatName = (chat: string) => `COALESCE((SELECT s.channel_name ${channelFrom(chat)}), 'um canal da Twitch')`;
export const twitchChatUrl = (chat: string) => `(SELECT 'https://www.twitch.tv/' || LOWER(s.login) ${channelFrom(chat)})`;
