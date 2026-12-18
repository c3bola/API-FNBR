/** Colunas do resumo de pessoa, a partir de um alias de iam.vw_user_profile. */
export function personJson(alias: string): string {
  return `json_build_object('id', ${alias}.id_user, 'telegramId', ${alias}.telegram_id, 'name', ${alias}.name,
    'username', ${alias}.username, 'avatar', ${alias}.avatar_url)`;
}
