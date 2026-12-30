/** SQL: o @ da Twitch ligada à conta, com o nome atual do canal quando ele está conectado. */
export const twitchLogin = (userColumn: string) => `(SELECT LOWER(COALESCE(CASE WHEN s.status = 'connected' THEN s.login END, i.provider_data->>'username'))
  FROM iam.tb_user_identity i LEFT JOIN gamification.tb_fortcards_streamer s ON s.fk_id_user = i.fk_id_user
  WHERE i.fk_id_user = ${userColumn} AND i.provider = 'twitch' AND NOT COALESCE(s.is_blocked, FALSE) LIMIT 1)`;

/** SQL: o canal, para o perfil público. Só de quem ligou "Sou streamer" (`config.is_streamer`): ter a Twitch ligada não basta, e um canal bloqueado pela equipe não aparece. */
export const twitchUrl = (userColumn: string) => `CASE WHEN config.is_streamer THEN 'https://www.twitch.tv/' || ${twitchLogin(userColumn)} END`;
