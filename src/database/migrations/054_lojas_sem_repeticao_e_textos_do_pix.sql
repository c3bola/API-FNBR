-- Loja do Rocket League: os itens de cada postagem, para não publicar de novo quando só um detalhe da loja muda.
-- Textos do Clubinho salvos no painel que ainda pediam nome e CPF. Aditiva e repetível.
ALTER TABLE bot_engine.tb_lojarl_post_log ADD COLUMN IF NOT EXISTS item_keys TEXT[];
COMMENT ON COLUMN bot_engine.tb_lojarl_post_log.item_keys IS 'Itens mostrados nesta postagem. Nulo nas anteriores à coluna.';
CREATE INDEX IF NOT EXISTS idx_lojarl_post_day ON bot_engine.tb_lojarl_post_log (fk_id_bot, shop_date);

-- /cadastro: o texto antigo descrevia o cadastro que não existe mais. Sem ele, vale o texto atual do bot; imagem e botões ficam.
UPDATE bot_engine.tb_command c SET response_config = c.response_config - 'text', updated_at = NOW()
FROM bot_engine.tb_module m JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot
WHERE m.id_module = c.fk_id_module AND b.category = 'Sorteios' AND c.command_trigger = '/cadastro' AND NOT c.is_custom
  AND c.response_config->>'text' ~* '\mcpf\M|full_name|nome completo';

-- Nos outros comandos, só as frases antigas mudam: o resto do texto é de quem o escreveu.
DO $$
DECLARE pair TEXT[];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ['Cadastre seus dados em /cadastro antes de pagar para receber as opções de plano automaticamente no privado!',
     'Depois de pagar, me envie no privado o <b>ID da transação</b> do comprovante (começa com E e tem 32 caracteres) e escolha o plano. Só na primeira vez: depois eu reconheço a sua conta.'],
    ['Com o /cadastro feito, eu reconheço o PIX nesse valor e o plano muda sozinho. Sem ele, mande o /comprovante e diga à equipe que é um upgrade.',
     'Depois de pagar, me envie no privado o <b>ID da transação</b> do comprovante, e o plano muda sozinho. Se a sua conta já é reconhecida, nem isso é preciso.'],
    ['<b>Prefere não cadastrar?</b> Depois de pagar, envie o comprovante com /comprovante',
     '<b>Não achou o ID?</b> Envie o comprovante com /comprovante'],
    ['use /cadastro e informe nome, CPF e e-mail uma única vez. Quando o seu PIX chegar, eu reconheço o pagamento e libero na hora.',
     'depois de pagar, me envie aqui o <b>ID da transação</b> que aparece no comprovante. Só na primeira vez: depois eu reconheço a sua conta.'],
    ['cadastre seus dados com /cadastro e a sua assinatura passa a ser liberada automaticamente.',
     'envie o ID da transação do comprovante e a sua assinatura é liberada sem esperar um administrador.'],
    ['Depois, envie o comprovante para um administrador.',
     'Depois de pagar, me envie no privado o ID da transação do comprovante. Veja como em /cadastro.']
  ] LOOP
    UPDATE bot_engine.tb_command c SET response_config = REPLACE(c.response_config::text, pair[1], pair[2])::jsonb, updated_at = NOW()
    FROM bot_engine.tb_module m JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot
    WHERE m.id_module = c.fk_id_module AND b.category = 'Sorteios' AND POSITION(pair[1] IN c.response_config::text) > 0;
  END LOOP;
END $$;
