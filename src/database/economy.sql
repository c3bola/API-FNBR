-- ==============================================================================
-- FORTNITE BRASIL - SCHEMA: ECONOMY
-- Assinaturas do Clubinho, caixa e sorteios.
-- Dependências: iam, community, bot_engine.
-- ==============================================================================
DROP SCHEMA IF EXISTS economy CASCADE;
CREATE SCHEMA economy;

-- ------------------------------------------------------------------------------
-- Clubinho
-- ------------------------------------------------------------------------------
-- Linha única com os valores usados no cálculo do caixa e na mensagem do /pix.
CREATE TABLE economy.tb_cash_config (
    id_config SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id_config = 1),
    base_value NUMERIC(10,2) NOT NULL DEFAULT 3.00 CHECK (base_value > 0),
    raffle_percent NUMERIC(5,2) NOT NULL DEFAULT 60.00,
    community_percent NUMERIC(5,2) NOT NULL DEFAULT 40.00,
    pix_key VARCHAR(150),
    pix_holder VARCHAR(150),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_cash_percent CHECK (
        raffle_percent >= 0 AND community_percent >= 0 AND raffle_percent + community_percent = 100)
);

-- Dados do membro do Clubinho que sobrevivem a renovações.
CREATE TABLE economy.tb_vip_profile (
    fk_id_user UUID PRIMARY KEY REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    custom_tag VARCHAR(16),
    benefits JSONB NOT NULL DEFAULT '{}'::jsonb, -- Exceções aos benefícios padrão, por chave
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE economy.tb_subscription (
    id_subscription SERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'cancelled')),
    cancel_reason TEXT,
    expiry_notified_at TIMESTAMPTZ,         -- Aviso de vencimento já enviado
    access_revoked_at TIMESTAMPTZ,          -- Cargo no Telegram já removido
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_subscription_period CHECK (end_date >= start_date)
);

CREATE UNIQUE INDEX uk_subscription_active_user ON economy.tb_subscription (fk_id_user) WHERE status = 'active';
CREATE INDEX idx_subscription_end ON economy.tb_subscription (status, end_date);

CREATE TABLE economy.tb_subscription_transaction (
    id_transaction SERIAL PRIMARY KEY,
    fk_id_subscription INT NOT NULL REFERENCES economy.tb_subscription(id_subscription) ON DELETE CASCADE,
    fk_id_registered_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    amount_paid NUMERIC(10,2) NOT NULL CHECK (amount_paid >= 0),
    months_added INT NOT NULL CHECK (months_added > 0),
    start_date DATE NOT NULL,               -- Período coberto por este pagamento
    end_date DATE NOT NULL,
    payment_method VARCHAR(50) NOT NULL DEFAULT 'pix',
    receipt_file_id TEXT,
    receipt_file_unique_id VARCHAR(100) UNIQUE, -- Impede registrar o mesmo comprovante duas vezes
    payment_date TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_transaction_subscription ON economy.tb_subscription_transaction (fk_id_subscription);
CREATE INDEX idx_transaction_period ON economy.tb_subscription_transaction (start_date, end_date);

-- ------------------------------------------------------------------------------
-- Sorteios
-- ------------------------------------------------------------------------------
CREATE TABLE economy.tb_giveaway (
    id_giveaway UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    number SERIAL UNIQUE,                   -- Número curto usado nos comandos do bot
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    type VARCHAR(50) NOT NULL DEFAULT 'Mensal',
    prize_value VARCHAR(100),               -- Valor anunciado (Ex: '2.800 V-Bucks')
    cost NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (cost >= 0), -- Custo real, debitado do caixa
    draw_date TIMESTAMPTZ,
    num_winners INT NOT NULL DEFAULT 1 CHECK (num_winners > 0),
    requires_subscription BOOLEAN NOT NULL DEFAULT FALSE,
    image_url TEXT,
    telegram_file_id TEXT,
    telegram_message_id BIGINT,
    status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'drawn', 'cancelled')),
    drawn_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_giveaway_status ON economy.tb_giveaway (status, created_at DESC);
CREATE INDEX idx_giveaway_comunidade ON economy.tb_giveaway (fk_id_comunidade, status);

CREATE TABLE economy.tb_giveaway_participant (
    fk_id_giveaway UUID NOT NULL REFERENCES economy.tb_giveaway(id_giveaway) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    win_position INT,                       -- NULL = não sorteado
    luck_weight NUMERIC(6,4),               -- Peso aplicado no sorteio, para auditoria
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_giveaway, fk_id_user)
);

CREATE INDEX idx_giveaway_participant_winner ON economy.tb_giveaway_participant (fk_id_user) WHERE win_position IS NOT NULL;

INSERT INTO economy.tb_cash_config DEFAULT VALUES;
