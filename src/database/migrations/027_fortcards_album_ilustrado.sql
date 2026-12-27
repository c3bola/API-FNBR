-- FortCards: álbum ilustrado, com a história do jogo em páginas e um lugar para cada card. Seção própria no menu do painel.
-- Aditiva e repetível; a versão anterior da API não lê nada daqui. Quem cria o álbum do Capítulo 1 é a API, ao iniciar (`fortcards.story.ts`).

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_story (
    id_story SERIAL PRIMARY KEY,
    code VARCHAR(40) NOT NULL UNIQUE,                  -- Endereço no site: /album/<code>
    title VARCHAR(80) NOT NULL,
    description VARCHAR(300) NOT NULL DEFAULT '',
    chapter INT CHECK (chapter > 0),                   -- Capítulo do jogo cujas skins o álbum reúne; nulo se não for um só
    chapter_label VARCHAR(40) NOT NULL DEFAULT '',     -- Escrito no rodapé das páginas
    is_published BOOLEAN NOT NULL DEFAULT FALSE,
    effects_enabled BOOLEAN NOT NULL DEFAULT TRUE,     -- Com falso, o site nem oferece a opção
    sound_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    music_url TEXT,
    turn_sound_url TEXT,
    display_order INT NOT NULL DEFAULT 0,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_story_page (
    id_page SERIAL PRIMARY KEY,
    fk_id_story INT NOT NULL REFERENCES gamification.tb_fortcards_story(id_story) ON DELETE CASCADE,
    seed_code VARCHAR(40),                             -- Página que veio pronta e pode ser restaurada; nulo nas criadas no painel
    is_cover BOOLEAN NOT NULL DEFAULT FALSE,
    is_hidden BOOLEAN NOT NULL DEFAULT FALSE,
    position INT NOT NULL,
    published_version INT,                             -- Versão no ar; nulo enquanto for só rascunho
    -- O que o site mostra: imagem final, posição dos cards e textos, todos da mesma versão.
    live JSONB,
    live_key CHAR(40),                                 -- Do que a imagem foi feita. Diferente do atual, ela é refeita
    render_error VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (fk_id_story, seed_code)
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_fortcards_story_cover ON gamification.tb_fortcards_story_page (fk_id_story) WHERE is_cover;
CREATE INDEX IF NOT EXISTS idx_fortcards_story_page_order ON gamification.tb_fortcards_story_page (fk_id_story, position);

-- Cada salvamento é uma versão nova, como nos modelos do Fabric.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_story_version (
    fk_id_page INT NOT NULL REFERENCES gamification.tb_fortcards_story_page(id_page) ON DELETE CASCADE,
    version INT NOT NULL,
    content JSONB NOT NULL,                            -- Temporada, seção, título, cenário, história e efeito
    canvas_json JSONB NOT NULL,
    fabric_version VARCHAR(20) NOT NULL,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_page, version)
);

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('fortcards.album', 'Álbuns', 'FORTCARDS', '/fortcards/albuns', 'BookImage', 71, 'community_mgmt', 'Álbuns ilustrados do site: páginas, textos, cards, efeitos e som'),
('fortcards.album.fabric', 'Fabric do álbum', 'FORTCARDS', '/fortcards/fabric', 'Palette', 72, 'community_mgmt', 'Desenho de cada página dos álbuns')
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code IN ('fortcards.album', 'fortcards.album.fabric')
ON CONFLICT DO NOTHING;
