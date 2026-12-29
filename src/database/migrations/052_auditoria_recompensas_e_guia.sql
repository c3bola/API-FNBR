-- Correções da auditoria de integridade: início das missões, qualificação das ofertas, recomeço da coleção, união de contas e pontos por ajuda.
-- Aditiva e repetível.

-- Missões: quando passaram a valer e se contam o que foi feito antes. As que já existem continuam como estavam (TRUE).
ALTER TABLE gamification.tb_fortcards_quest ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;
ALTER TABLE gamification.tb_fortcards_quest ADD COLUMN IF NOT EXISTS is_retroactive BOOLEAN NOT NULL DEFAULT TRUE;
UPDATE gamification.tb_fortcards_quest SET activated_at = COALESCE(starts_at, created_at) WHERE activated_at IS NULL AND is_active;
COMMENT ON COLUMN gamification.tb_fortcards_quest.activated_at IS 'Primeira vez em que foi ligada. Sem starts_at, é o início da contagem, a não ser que is_retroactive.';
COMMENT ON COLUMN gamification.tb_fortcards_quest.is_retroactive IS 'Sem starts_at, conta também o que a pessoa fez antes de a missão entrar no ar.';

-- Quem apagou a coleção já perdeu a recompensa: sair do canal depois disso não cobra nada.
ALTER TABLE gamification.tb_fortcards_quest_done ADD COLUMN IF NOT EXISTS discarded_at TIMESTAMPTZ;
COMMENT ON COLUMN gamification.tb_fortcards_quest_done.discarded_at IS 'Quando a pessoa apagou a coleção, com ou sem saldo: a recompensa foi embora com ela.';
UPDATE gamification.tb_fortcards_quest_done d SET discarded_at = wiped.at
FROM (SELECT fk_id_user, MAX(created_at) AS at FROM (
        SELECT fk_id_user, created_at FROM gamification.tb_fortcards_removal WHERE reason = 'reset'
        UNION ALL SELECT fk_id_user, created_at FROM gamification.tb_fortcards_statement WHERE origin = 'reset') resets GROUP BY fk_id_user) wiped
WHERE wiped.fk_id_user = d.fk_id_user AND d.discarded_at IS NULL AND d.created_at < wiped.at;

-- Trocas: o momento em que a oferta passou a contar para as missões de abrir trocas e pedidos.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'gamification' AND table_name = 'tb_fortcards_trade' AND column_name = 'qualified_at') THEN
        ALTER TABLE gamification.tb_fortcards_trade ADD COLUMN qualified_at TIMESTAMPTZ;
        -- O que já contava pela data de abertura continua no mesmo período: nada é pago de novo.
        UPDATE gamification.tb_fortcards_trade SET qualified_at = created_at
        WHERE status = 'done' OR (status = 'open' AND kind = 'offer' AND created_at <= NOW() - INTERVAL '1 hour');
    END IF;
END $$;
COMMENT ON COLUMN gamification.tb_fortcards_trade.qualified_at IS 'Quando foi aceita ou completou uma hora na vitrine. Nulo, ainda não conta para as missões. Cancelar depois não apaga.';
CREATE INDEX IF NOT EXISTS idx_fortcards_trade_unqualified ON gamification.tb_fortcards_trade (created_at) WHERE qualified_at IS NULL AND status IN ('open', 'done');

-- União de contas: o que cada uma tinha e o que ficou.
ALTER TABLE gamification.tb_fortcards_merge ADD COLUMN IF NOT EXISTS snapshot JSONB;
COMMENT ON COLUMN gamification.tb_fortcards_merge.snapshot IS 'from (conta incorporada), into (conta que ficou) e after: moedas, cards, estilos e missões. Uma união antiga não tem.';

-- Elementário: a ajuda sempre fica no histórico, mas só vale pontos quando o elemental era novo para quem agradeceu.
ALTER TABLE gamification.tb_elemental_help_log ADD COLUMN IF NOT EXISTS is_scored BOOLEAN NOT NULL DEFAULT TRUE;
COMMENT ON COLUMN gamification.tb_elemental_help_log.is_scored IS 'Vale pontos no ranking. Os registros anteriores à regra continuam valendo.';
CREATE INDEX IF NOT EXISTS idx_elemental_help_scored ON gamification.tb_elemental_help_log (fk_id_receiver, fk_id_season, fk_id_variant) WHERE action = 'thank' AND is_scored;

-- Missões iniciais: o título e o texto dizem o que é medido. Só muda o que ninguém reescreveu no painel.
UPDATE gamification.tb_fortcards_quest q SET title = fresh.title, description = fresh.description
FROM (VALUES
  ('w1q1', 'Iniciar o bot', 'Envie /start no privado do bot.', 'Começar a coleção', 'Abra a sua conta no bot, com /start, ou no site fortcards.me.'),
  ('w1q2', 'Criar o seu álbum', 'Envie /capa no privado e escolha a capa do seu álbum.', 'Criar o álbum', 'Escolha uma capa com /capa, ou abra o primeiro pacotinho no site.'),
  ('w1q4', 'Conseguir uma estrela de batalha', 'Abra 4 pacotinhos no mesmo dia e use /estrela.', 'Abrir um pacotinho com estrela', 'Ganhe uma estrela abrindo pacotinhos de cupom no mesmo dia e use-a em /estrela ou no site.')
) AS fresh(code, old_title, old_description, title, description)
WHERE q.code = fresh.code AND q.title = fresh.old_title AND q.description = fresh.old_description;

-- /help: as descrições são o que as pessoas leem na lista. Só muda o que ninguém reescreveu no painel, e as cópias dos bots acompanham.
UPDATE bot_engine.tb_command c SET description = fresh.description, updated_at = NOW()
FROM (VALUES
  ('/tarefas', 'Lista as missões e confere as concluídas', 'Missões e o que falta em cada uma'),
  ('/saldo', 'Mostra cupons, estrelas e V-Bucks', 'Seus cupons, estrelas e V-Bucks'),
  ('/capa', 'Cria o álbum ou troca a capa dele', 'Cria o álbum ou troca a capa'),
  ('/album', 'Mostra os cards da pessoa, ou um deles pelo número', 'Seus cards; com o número, mostra um deles'),
  ('/estrela', 'Usa uma estrela de batalha para ganhar uma skin do Passe', 'Abre um pacotinho com uma estrela'),
  ('/card', 'Abre um pacotinho com um cupom de skin', 'Abre um pacotinho com um cupom'),
  ('/clube', 'Entrega uma skin do Clube do Fortnite, só para assinantes do Clubinho', 'Skin do Clube, para quem assina'),
  ('/evoluir', 'Junta cópias de um card e libera o próximo estilo da skin', 'Troca cópias pelo próximo estilo da skin'),
  ('/loja', 'Mostra as skins da Loja de hoje e compra os cards com V-Bucks da coleção', 'Compra cards das skins da Loja de hoje'),
  ('/trocar', 'Troca cards com outra pessoa ou publica uma oferta', 'Propõe uma troca ou pede um card'),
  ('/paratroca', 'Marca os cards que a pessoa aceita entregar em uma troca', 'Marca os cards que você aceita entregar'),
  ('/desejos', 'Cards que a pessoa quer, com aviso quando um entra para troca', 'Avisa quando um card entrar para troca'),
  ('/sobre', 'Informações sobre o bot', 'O que é este bot'),
  ('/apoie', 'Mostra os códigos de apoiador', 'Códigos de criador da comunidade'),
  ('/ajuda', 'Explica como jogar', 'Como jogar e a lista de comandos'),
  ('/start', 'Cria a conta e abre o tutorial', 'Começa a coleção'),
  ('/combo', 'Monta um combo com uma skin e quatro itens', 'Monta um combo: skin e itens separados por |'),
  ('/sprite', 'Consulta um elemental pelo nome', 'Consulta um elemental pelo nome: /sprite Duck'),
  ('/comparar', 'Compara duas coleções', 'Compara a sua coleção com a de outra pessoa: /comparar @username'),
  ('/agradecer', 'Registra quem ajudou você', 'Registra quem ajudou você, respondendo à mensagem da pessoa'),
  ('/x1', 'Desafia alguém para um duelo', 'Desafia para um duelo, respondendo à mensagem da pessoa'),
  ('/ranking', 'Rankings do grupo', 'Rankings do grupo: X1, skins e coleção'),
  ('/adm', 'Chama os administradores', 'Chama os administradores, respondendo à mensagem com problema'),
  ('/ban', 'Bane um membro', 'Super Admin bane quem responder; Clubinho abre votação'),
  ('/warn', 'Adverte um membro', 'Adverte quem você responder'),
  ('/mute', 'Silencia um membro', 'Silencia quem você responder: /mute 1h motivo'),
  ('/unmute', 'Remove o silenciamento', 'Devolve a fala a quem você responder'),
  ('/unban', 'Remove um banimento', 'Remove um banimento, pela resposta ou pelo ID'),
  ('/link', 'Envia o link do grupo de atendimento', 'Envia à pessoa do ticket o link do atendimento'),
  ('/fecharticket', 'Encerra um atendimento', 'Encerra um atendimento: /fecharticket #A1B2C3D4'),
  ('/extra', 'Salva uma resposta rápida', 'Salva a mensagem respondida como #extra: /extra palavra'),
  ('/extradel', 'Remove uma resposta rápida', 'Remove uma resposta rápida: /extradel palavra'),
  ('/extralist', 'Lista as respostas', 'Lista as respostas rápidas do grupo'),
  ('/caixa', 'Caixa do Clubinho', 'Entradas, saídas e saldo do Clubinho'),
  ('/pix', 'Dados para pagamento', 'Planos, preços e a chave Pix do Clubinho'),
  ('/cadastro', 'Cadastra seus dados para identificação automática de pagamentos PIX', 'Libera a assinatura com o ID da transação do Pix'),
  ('/comprovante', 'Envia o comprovante do PIX para um administrador liberar a assinatura', 'Envia o comprovante para a equipe liberar a assinatura'),
  ('/meuplano', 'Mostra o seu plano do Clubinho e os benefícios dele', 'Seu plano, os benefícios e quando as cotas renovam'),
  ('/settag', 'Escolhe o título do Clubinho', 'Escolhe o seu título nos grupos: /settag Pro Player'),
  ('/loja', 'Mostra a loja atual do Rocket League desenhada no Fabric', 'Loja atual em imagem'),
  ('/secoes', 'Navega pelas seções e itens da loja atual', 'Seções, pacotes e itens da loja atual'),
  ('/buscar', 'Busca um item na loja atual por nome, raridade ou cor', 'Procura na loja por nome, raridade ou cor'),
  ('/reset', 'Mostra quando a loja atual expira e seções em breve', 'Quando a loja troca e o que vem em breve'),
  ('/historico', 'Consulta dias anteriores da loja do Rocket League', 'Lojas de dias anteriores'),
  ('/aparicoes', 'Mostra o histórico de aparições de um item na loja', 'Quando um item já apareceu'),
  ('/alertas', 'Gerencia seus alertas de itens desejados na loja', 'Avisos dos itens que você quer'),
  ('/help', 'Menu inicial e lista de comandos do bot Rocket League', 'Menu inicial e lista de comandos'),
  ('/postarloja', 'Publica manualmente a loja atual no canal/grupos', 'Publica a loja atual nos destinos configurados')
) AS fresh(command_trigger, old_description, description)
WHERE c.command_trigger = fresh.command_trigger AND c.description = fresh.old_description AND NOT c.is_custom;
