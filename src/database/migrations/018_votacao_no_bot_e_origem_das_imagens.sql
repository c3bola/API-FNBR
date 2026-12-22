-- Votação do FNBR Awards pelo FortMe (/votacao) e origem das imagens da biblioteca.
-- Aditiva e repetível; a versão anterior da API ignora as colunas e a tabela novas.

-- ------------------------------------------------------------------------------
-- Escolhas feitas no bot antes do envio. Ao enviar, viram uma cédula e somem daqui.
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fnbrawards.tb_ballot_draft (
    fk_id_event INT NOT NULL REFERENCES fnbrawards.tb_event(id_event) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_category INT NOT NULL REFERENCES fnbrawards.tb_category(id_category) ON DELETE CASCADE,
    fk_id_nominee INT NOT NULL REFERENCES fnbrawards.tb_nominee(id_nominee) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_nominee)
);

CREATE INDEX IF NOT EXISTS idx_awards_ballot_draft_event_user ON fnbrawards.tb_ballot_draft (fk_id_event, fk_id_user);

-- ------------------------------------------------------------------------------
-- Comando /votacao no FortMe e nas cópias dele
-- ------------------------------------------------------------------------------
INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/votacao', ARRAY['/votar', '/awards'], 'Vota no FNBR Awards', 'community', 'community', FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'geral'
WHERE COALESCE(b.fk_id_source_bot, b.id_bot) = 'fortme'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

-- ------------------------------------------------------------------------------
-- De onde veio cada imagem da biblioteca: enviada, copiada da base de conhecimento ou montada no Fabric.
-- As montadas guardam a versão do modelo e o cosmético usados, para o painel mostrar e redesenhar.
-- ------------------------------------------------------------------------------
ALTER TABLE bot_engine.tb_render_asset ADD COLUMN IF NOT EXISTS origin VARCHAR(16) NOT NULL DEFAULT 'upload';
ALTER TABLE bot_engine.tb_render_asset DROP CONSTRAINT IF EXISTS chk_render_asset_origin;
ALTER TABLE bot_engine.tb_render_asset ADD CONSTRAINT chk_render_asset_origin CHECK (origin IN ('upload', 'knowledge', 'fabric'));
ALTER TABLE bot_engine.tb_render_asset ADD COLUMN IF NOT EXISTS fk_id_template_version UUID
    REFERENCES bot_engine.tb_render_template_version(id_version) ON DELETE SET NULL;
ALTER TABLE bot_engine.tb_render_asset ADD COLUMN IF NOT EXISTS fk_id_cosmetic INT
    REFERENCES cosmetics.tb_cosmetic(id_cosmetic) ON DELETE SET NULL;
