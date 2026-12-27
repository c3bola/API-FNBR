-- FortCards: quem pode receber cada skin e entrega de um card pelo painel. Sites: qual modelo do Fabric cada um mostra.
-- Aditiva e repetível; a versão anterior da API não lê nada daqui.

-- Públicos: grupos de pessoas que podem receber um card pelo bot, pela loja e pelas trocas --------------------------
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_audience (
    id_audience SERIAL PRIMARY KEY,
    code VARCHAR(20) UNIQUE,                           -- 'all' e 'club' são calculados na hora; nulo nos grupos montados no painel
    name VARCHAR(60) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_fortcards_audience_name ON gamification.tb_fortcards_audience (LOWER(name));

INSERT INTO gamification.tb_fortcards_audience (code, name) VALUES ('all', 'Todos os jogadores'), ('club', 'Membros do Clubinho') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_audience_member (
    fk_id_audience INT NOT NULL REFERENCES gamification.tb_fortcards_audience(id_audience) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_audience, fk_id_user)
);
CREATE INDEX IF NOT EXISTS idx_fortcards_audience_member_user ON gamification.tb_fortcards_audience_member (fk_id_user);

-- Sem nenhuma linha vale a regra automática: skin do Clube só para o Clubinho, as outras para todos.
-- RESTRICT: apagar um grupo em uso abriria os cards dele para todo mundo.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_card_audience (
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE,
    fk_id_audience INT NOT NULL REFERENCES gamification.tb_fortcards_audience(id_audience) ON DELETE RESTRICT,
    PRIMARY KEY (fk_id_card, fk_id_audience)
);
CREATE INDEX IF NOT EXISTS idx_fortcards_card_audience ON gamification.tb_fortcards_card_audience (fk_id_audience);

-- Cards entregues por alguém da equipe ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_delivery (
    id_delivery BIGSERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE RESTRICT,
    amount INT NOT NULL CHECK (amount > 0),
    note VARCHAR(255),
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fortcards_delivery_user ON gamification.tb_fortcards_delivery (fk_id_user, id_delivery DESC);

-- Modelo do Fabric que cada site mostra. Sem linha, o site usa o padrão dele ----------------------------------------
CREATE TABLE IF NOT EXISTS bot_engine.tb_site_template (
    place VARCHAR(40) PRIMARY KEY,                     -- 'fortcards_card' ou 'elementario_combo'
    template_code VARCHAR(50) NOT NULL,
    fk_id_updated_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Card desenhado com o modelo do site. A imagem anterior fica no ar até a nova ficar pronta.
ALTER TABLE gamification.tb_fortcards_card ADD COLUMN IF NOT EXISTS site_image_url TEXT;
ALTER TABLE gamification.tb_fortcards_card ADD COLUMN IF NOT EXISTS site_image_key CHAR(40); -- Do que a imagem foi feita

-- Combo publicado que precisa ser desenhado de novo, sem tirar a imagem atual do site.
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS needs_redraw BOOLEAN NOT NULL DEFAULT FALSE;

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('tools.sites', 'Sites', 'FERRAMENTAS', '/ferramentas/sites', 'Globe', 79, 'tools', 'Modelo do Fabric que cada site mostra. O logo de cada site só um Super Admin troca')
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'tools.sites'
ON CONFLICT DO NOTHING;
