-- FortCards: grupos de cards (eventos e outros), para filtrar e liberar em lote. Clubinho: divulgação de Super Admin, que não tem assinatura.
-- Aditiva e repetível; a versão anterior da API não lê os grupos e continua gravando a assinatura nas divulgações.

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_group (
    id_group SERIAL PRIMARY KEY,
    code VARCHAR(40) UNIQUE,                -- Liga o evento à regra que o preenche; nulo nos criados no painel
    name VARCHAR(60) NOT NULL,
    kind VARCHAR(10) NOT NULL DEFAULT 'custom' CHECK (kind IN ('event', 'custom')), -- Só os eventos aparecem no site
    display_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_fortcards_group_name ON gamification.tb_fortcards_group (LOWER(name));

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_group_card (
    fk_id_group INT NOT NULL REFERENCES gamification.tb_fortcards_group(id_group) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE,
    -- Falso guarda que alguém tirou o card do grupo, para a classificação automática não o trazer de volta.
    is_member BOOLEAN NOT NULL DEFAULT TRUE,
    is_manual BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (fk_id_group, fk_id_card)
);
CREATE INDEX IF NOT EXISTS idx_fortcards_group_card_card ON gamification.tb_fortcards_group_card (fk_id_card) WHERE is_member;

INSERT INTO gamification.tb_fortcards_group (code, name, kind, display_order) VALUES
    ('natal', 'Natal', 'event', 10),
    ('inverno', 'Inverno', 'event', 20),
    ('ano-novo-lunar', 'Ano Novo Lunar', 'event', 30),
    ('namorados', 'Dia dos Namorados', 'event', 40),
    ('sao-patricio', 'Dia de São Patrício', 'event', 50),
    ('primavera', 'Primavera', 'event', 60),
    ('pascoa', 'Páscoa', 'event', 70),
    ('verao', 'Verão', 'event', 80),
    ('halloween', 'Halloween', 'event', 90),
    ('futebol', 'Futebol', 'event', 100),
    ('fncs', 'FNCS', 'event', 110)
ON CONFLICT DO NOTHING;

-- Super Admins têm os benefícios do Clubinho sem assinar: a divulgação deles conta por pessoa.
ALTER TABLE economy.tb_promotion ALTER COLUMN fk_id_subscription DROP NOT NULL;
