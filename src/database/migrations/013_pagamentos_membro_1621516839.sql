-- Corrige o histórico de pagamentos do membro Telegram 1621516839: sempre pagou R$ 10,00 por mês.
-- Aditiva e repetível; compatível com a versão anterior da API.

UPDATE economy.tb_subscription_transaction t
SET amount_paid = ROUND((t.months_added * 10)::numeric, 2)
FROM economy.tb_subscription s
JOIN iam.tb_user_identity i ON i.fk_id_user = s.fk_id_user AND i.provider = 'telegram'
WHERE t.fk_id_subscription = s.id_subscription
  AND i.provider_user_id = '1621516839'
  AND t.amount_paid IS DISTINCT FROM ROUND((t.months_added * 10)::numeric, 2);
