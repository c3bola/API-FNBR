-- FortCards: coleção de cards das skins, com cupons, estrelas, trocas e missões.
-- Aditiva e repetível; a versão anterior da API não conhece estas tabelas e o bot continua desligado até receber o token.

-- Cards -------------------------------------------------------------------------------------------------------
-- O número é o que as pessoas digitam no /trocar. Nome, raridade, temporada e arte vêm do catálogo de cosméticos.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_card (
    id_card INT PRIMARY KEY CHECK (id_card > 0),
    fk_id_cosmetic INT NOT NULL UNIQUE REFERENCES cosmetics.tb_cosmetic(id_cosmetic) ON DELETE RESTRICT,
    source VARCHAR(20) NOT NULL DEFAULT 'itemshop' CHECK (source IN (
        'itemshop', 'battlepass', 'smallpass', 'crew', 'startpack', 'cash', 'savetheworld', 'playstation', 'xbox', 'switch', 'mobile', 'twitch', 'nvidia', 'intel')),
    -- 'available' sai nos pacotinhos; 'hidden' foi retirado; 'pending' aguarda conferência no painel.
    status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('available', 'hidden', 'pending')),
    price INT CHECK (price >= 0),
    image_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON COLUMN gamification.tb_fortcards_card.image_url IS 'Arte própria do card. NULL usa a do catálogo de cosméticos.';
CREATE INDEX IF NOT EXISTS idx_fortcards_card_draw ON gamification.tb_fortcards_card (source) WHERE status = 'available';

-- Capas dos álbuns --------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_cover (
    id_cover SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    image_url TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    display_order INT NOT NULL DEFAULT 0,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Jogadores ---------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_player (
    fk_id_user UUID PRIMARY KEY REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_cover INT REFERENCES gamification.tb_fortcards_cover(id_cover) ON DELETE SET NULL,
    coupons INT NOT NULL DEFAULT 0 CHECK (coupons >= 0),
    stars INT NOT NULL DEFAULT 0 CHECK (stars >= 0),
    vbucks INT NOT NULL DEFAULT 0 CHECK (vbucks >= 0),
    album_at TIMESTAMPTZ,
    free_until TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON COLUMN gamification.tb_fortcards_player.album_at IS 'Quando criou o álbum. Sem álbum não há cards nem trocas.';
COMMENT ON COLUMN gamification.tb_fortcards_player.free_until IS 'Até quando os cupons grátis já foram contados.';

-- Todo crédito e débito. O saldo fica em tb_fortcards_player e muda na mesma transação.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_statement (
    id_statement BIGSERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    coin VARCHAR(10) NOT NULL CHECK (coin IN ('coupon', 'star', 'vbuck')),
    amount INT NOT NULL CHECK (amount <> 0),
    origin VARCHAR(10) NOT NULL CHECK (origin IN ('start', 'free', 'card', 'daily', 'quest', 'bonus')),
    reference VARCHAR(60),
    note VARCHAR(255),
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON COLUMN gamification.tb_fortcards_statement.reference IS 'O que gerou o lançamento: dia, missão ou card.';
CREATE INDEX IF NOT EXISTS idx_fortcards_statement_user ON gamification.tb_fortcards_statement (fk_id_user, created_at DESC);
-- Boas-vindas, estrela do dia e missão são creditadas uma única vez.
CREATE UNIQUE INDEX IF NOT EXISTS uk_fortcards_statement_once ON gamification.tb_fortcards_statement (fk_id_user, origin, coin, reference)
    WHERE origin IN ('start', 'daily', 'quest');

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_album (
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE RESTRICT,
    amount INT NOT NULL DEFAULT 1 CHECK (amount > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_card)
);
CREATE INDEX IF NOT EXISTS idx_fortcards_album_card ON gamification.tb_fortcards_album (fk_id_card);

-- Missões -----------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_quest (
    id_quest SERIAL PRIMARY KEY,
    code VARCHAR(20) UNIQUE,
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('start', 'album', 'cards', 'star', 'join')),
    title VARCHAR(100) NOT NULL,
    description VARCHAR(190) NOT NULL DEFAULT '',
    target INT NOT NULL DEFAULT 1 CHECK (target > 0),
    chat VARCHAR(64),
    reward_coin VARCHAR(10) NOT NULL DEFAULT 'vbuck' CHECK (reward_coin IN ('coupon', 'star', 'vbuck')),
    reward_amount INT NOT NULL CHECK (reward_amount > 0),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    display_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_fortcards_quest_chat CHECK (kind <> 'join' OR chat IS NOT NULL)
);
COMMENT ON COLUMN gamification.tb_fortcards_quest.chat IS 'Canal ou grupo da missão de participar: @usuario ou ID. O bot precisa ser administrador do canal para conferir.';

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_quest_done (
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_quest INT NOT NULL REFERENCES gamification.tb_fortcards_quest(id_quest) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_quest)
);

-- Trocas ------------------------------------------------------------------------------------------------------
-- Diretas, feitas num grupo em resposta a alguém, ou ofertas publicadas na vitrine, que qualquer pessoa pode aceitar.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_trade (
    id_trade UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_partner UUID REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL,
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('direct', 'offer')),
    -- 'draft' é a oferta ainda não publicada. Vencida continua 'open' até alguém tentar aceitar; expires_at é o que vale.
    status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('draft', 'open', 'done', 'cancelled')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_fortcards_trade_user ON gamification.tb_fortcards_trade (fk_id_user, status);
CREATE INDEX IF NOT EXISTS idx_fortcards_trade_created ON gamification.tb_fortcards_trade (created_at DESC);

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_trade_item (
    fk_id_trade UUID NOT NULL REFERENCES gamification.tb_fortcards_trade(id_trade) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE RESTRICT,
    -- 'give': quem abriu a troca entrega. 'take': recebe.
    side VARCHAR(4) NOT NULL CHECK (side IN ('give', 'take')),
    PRIMARY KEY (fk_id_trade, fk_id_card)
);

-- Dados iniciais ----------------------------------------------------------------------------------------------
INSERT INTO gamification.tb_fortcards_quest (code, kind, title, description, target, chat, reward_amount, display_order) VALUES
('w1q1',  'start', 'Iniciar o bot',                      'Envie /start no privado do bot.',                                1, NULL,                     800, 1),
('w1q2',  'album', 'Criar o seu álbum',                  'Envie /capa no privado e escolha a capa do seu álbum.',          1, NULL,                     800, 2),
('w1q3',  'cards', 'Ter 10 cards diferentes',            'Use /card ou troque cards até ter 10 diferentes no álbum.',     10, NULL,                     800, 3),
('w1q4',  'star',  'Conseguir uma estrela de batalha',   'Abra 4 pacotinhos no mesmo dia e use /estrela.',                 1, NULL,                     800, 4),
('w1q6',  'join',  'Entrar no @BrasilFortnite',          'Entre no canal @BrasilFortnite e abra /tarefas de novo.',        1, '@BrasilFortnite',        800, 5),
('w1q8',  'join',  'Entrar no @regrasfortnite',          'Entre no canal @regrasfortnite e abra /tarefas de novo.',        1, '@regrasfortnite',        800, 6),
('w1q9',  'join',  'Entrar no @fortnitewallpapersbr',    'Entre no canal @fortnitewallpapersbr e abra /tarefas de novo.',  1, '@fortnitewallpapersbr',  800, 7),
('w1q10', 'join',  'Entrar no @CentralFortnite',         'Entre no canal @CentralFortnite e abra /tarefas de novo.',       1, '@CentralFortnite',       800, 8)
ON CONFLICT (code) DO NOTHING;

INSERT INTO bot_engine.tb_module (fk_id_bot, code, name, description, icon)
SELECT b.id_bot, m.code, m.name, m.description, m.icon
FROM bot_engine.tb_bot b CROSS JOIN (VALUES
  ('colecao', 'Coleção de Cards', 'Pacotinhos, álbum, saldo e missões', 'Layers'),
  ('trocas',  'Trocas',           'Troca de cards em grupos e na vitrine', 'Handshake'),
  ('ajuda',   'Início e Ajuda',   'Boas-vindas, tutorial e informações', 'Headphones')
) AS m(code, name, description, icon)
WHERE b.category = 'Coleção de Cards'
ON CONFLICT (fk_id_bot, code) DO NOTHING;

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, c.command_trigger, c.aliases, c.description, 'community', 'community', c.requires_worker
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot
JOIN (VALUES
  ('colecao', '/card',    ARRAY['/pacotinho'],         'Abre um pacotinho com um cupom de skin', TRUE),
  ('colecao', '/estrela', ARRAY[]::text[],             'Usa uma estrela de batalha para ganhar uma skin do Passe', TRUE),
  ('colecao', '/album',   ARRAY[]::text[],             'Mostra os cards da pessoa, ou um deles pelo número', TRUE),
  ('colecao', '/capa',    ARRAY[]::text[],             'Cria o álbum ou troca a capa dele', FALSE),
  ('colecao', '/saldo',   ARRAY[]::text[],             'Mostra cupons, estrelas e V-Bucks', FALSE),
  ('colecao', '/tarefas', ARRAY['/missoes'],           'Lista as missões e confere as concluídas', FALSE),
  ('trocas',  '/trocar',  ARRAY[]::text[],             'Troca cards com outra pessoa ou publica uma oferta', TRUE),
  ('ajuda',   '/start',   ARRAY['/iniciar'],           'Cria a conta e abre o tutorial', FALSE),
  ('ajuda',   '/ajuda',   ARRAY['/help', '/tutorial'], 'Explica como jogar', FALSE),
  ('ajuda',   '/apoie',   ARRAY[]::text[],             'Mostra os códigos de apoiador', FALSE),
  ('ajuda',   '/sobre',   ARRAY['/squad'],             'Informações sobre o bot', FALSE)
) AS c(module_code, command_trigger, aliases, description, requires_worker) ON c.module_code = m.code
WHERE b.category = 'Coleção de Cards'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

-- Aparece no painel, ainda desligado: só entra em operação com o token gravado e o bot ativado.
UPDATE bot_engine.tb_bot SET is_active = TRUE, status = 'offline' WHERE id_bot = 'fortcards' AND NOT is_active;
