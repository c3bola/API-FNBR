-- Integração com Mercado Pago (recebimento de PIX, cadastro prévio de pagadores e registro automático).
-- Aditiva e repetível; compatível com a versão anterior da API e do gateway.

-- ------------------------------------------------------------------------------
-- Cadastro prévio do pagador (feito pelo usuário no privado do SorteioFnbrBot)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS economy.tb_mp_payer_profile (
    fk_id_user UUID PRIMARY KEY REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    full_name VARCHAR(160) NOT NULL,
    normalized_name VARCHAR(160) NOT NULL,
    cpf_masked VARCHAR(20) NOT NULL,        -- Ex: ***.123.456-**
    cpf_middle_6 CHAR(6) NOT NULL,          -- Os 6 dígitos centrais expostos pelo Bacen/MP no CPF mascarado
    cpf_hash CHAR(64) NOT NULL,             -- SHA-256 dos 11 dígitos do CPF (para match exato sem guardar em texto puro)
    email VARCHAR(160),
    email_normalized VARCHAR(160),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_mp_payer_cpf_middle ON economy.tb_mp_payer_profile (cpf_middle_6);
CREATE INDEX IF NOT EXISTS idx_mp_payer_cpf_hash ON economy.tb_mp_payer_profile (cpf_hash);
CREATE INDEX IF NOT EXISTS idx_mp_payer_name ON economy.tb_mp_payer_profile (normalized_name);
CREATE INDEX IF NOT EXISTS idx_mp_payer_email ON economy.tb_mp_payer_profile (email_normalized) WHERE email_normalized IS NOT NULL;

-- ------------------------------------------------------------------------------
-- Flags de pagamento automático e plano a definir nas transações de assinatura
-- ------------------------------------------------------------------------------
ALTER TABLE economy.tb_subscription_transaction
    ADD COLUMN IF NOT EXISTS is_automatic BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE economy.tb_subscription_transaction
    ADD COLUMN IF NOT EXISTS plan_pending BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE economy.tb_subscription_transaction
    ADD COLUMN IF NOT EXISTS mp_payment_id VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS uk_transaction_mp_payment
    ON economy.tb_subscription_transaction (mp_payment_id) WHERE mp_payment_id IS NOT NULL;

-- ------------------------------------------------------------------------------
-- Recebimentos PIX monitorados via webhook do Mercado Pago
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS economy.tb_mp_pix_payment (
    id_mp_payment UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    mp_payment_id VARCHAR(64) NOT NULL UNIQUE,
    status VARCHAR(30) NOT NULL DEFAULT 'received' CHECK (status IN (
        'received', 'awaiting_choice', 'confirmed', 'awaiting_admin', 'unmatched', 'ambiguous', 'ignored')),
    amount NUMERIC(10,2) NOT NULL CHECK (amount >= 0),
    currency_id VARCHAR(10) NOT NULL DEFAULT 'BRL',
    mp_status VARCHAR(40) NOT NULL,
    mp_payment_method VARCHAR(40),
    mp_payment_type VARCHAR(40),
    payer_name VARCHAR(200),                -- Nome recebido no payload do Mercado Pago
    payer_cpf_raw VARCHAR(40),              -- CPF recebido (geralmente mascarado ***.000.000-**)
    payer_email VARCHAR(200),               -- E-mail recebido (pode vir mascarado ou nulo)
    match_method VARCHAR(40),               -- Como o usuário foi identificado
    fk_id_user UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    is_automatic BOOLEAN NOT NULL DEFAULT TRUE,
    plan_pending BOOLEAN NOT NULL DEFAULT FALSE, -- TRUE quando o usuário toca em "Falar com adm" (a definir plano)
    calculated_options JSONB NOT NULL DEFAULT '[]'::jsonb,
    chosen_plan_id INT REFERENCES economy.tb_club_plan(id_plan) ON DELETE SET NULL,
    chosen_months INT CHECK (chosen_months IS NULL OR chosen_months > 0),
    fk_id_transaction INT REFERENCES economy.tb_subscription_transaction(id_transaction) ON DELETE SET NULL,
    fk_id_ticket VARCHAR(8) REFERENCES community.tb_ticket(id_ticket) ON DELETE SET NULL,
    raw_payload JSONB,
    notified_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_mp_pix_status ON economy.tb_mp_pix_payment (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mp_pix_user ON economy.tb_mp_pix_payment (fk_id_user, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mp_pix_plan_pending ON economy.tb_mp_pix_payment (plan_pending, created_at DESC) WHERE plan_pending;

-- ------------------------------------------------------------------------------
-- Comando /cadastro no SorteioFnbrBot (e suas cópias)
-- ------------------------------------------------------------------------------
INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level)
SELECT m.id_module, '/cadastro', ARRAY['/cadastropix', '/cadastro_pix'],
       'Cadastra seus dados para identificação automática de pagamentos PIX', 'community', 'community'
FROM bot_engine.tb_bot b
JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'clubinho'
WHERE COALESCE(b.fk_id_source_bot, b.id_bot) = 'sorteio'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;
