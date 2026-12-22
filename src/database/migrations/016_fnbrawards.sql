-- Schema fnbrawards: gestão de eventos, categorias, indicados com mídia (texto, imagem ou YouTube) e votação autenticada.
-- Aditiva e repetível; compatível com a versão anterior da API, do painel e dos bots.

CREATE SCHEMA IF NOT EXISTS fnbrawards;

CREATE TABLE IF NOT EXISTS fnbrawards.tb_event (
    id_event SERIAL PRIMARY KEY,
    slug VARCHAR(80) NOT NULL UNIQUE,
    year SMALLINT NOT NULL CHECK (year BETWEEN 2017 AND 2100),
    title VARCHAR(150) NOT NULL,
    subtitle VARCHAR(300),
    description TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'open', 'closed', 'archived')),
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    results_published BOOLEAN NOT NULL DEFAULT FALSE,
    allow_vote_edit BOOLEAN NOT NULL DEFAULT FALSE,
    require_telegram BOOLEAN NOT NULL DEFAULT TRUE,
    voting_starts_at TIMESTAMPTZ,
    voting_ends_at TIMESTAMPTZ,
    cover_image_url TEXT,
    legacy_respondents INT CHECK (legacy_respondents IS NULL OR legacy_respondents >= 0),
    source_note TEXT,
    created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_awards_event_window CHECK (
        voting_starts_at IS NULL OR voting_ends_at IS NULL OR voting_ends_at > voting_starts_at
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uk_awards_event_featured ON fnbrawards.tb_event (is_featured) WHERE is_featured;
CREATE INDEX IF NOT EXISTS idx_awards_event_status_year ON fnbrawards.tb_event (status, year DESC, id_event DESC);

CREATE TABLE IF NOT EXISTS fnbrawards.tb_category (
    id_category SERIAL PRIMARY KEY,
    fk_id_event INT NOT NULL REFERENCES fnbrawards.tb_event(id_event) ON DELETE CASCADE,
    slug VARCHAR(80) NOT NULL,
    title VARCHAR(150) NOT NULL,
    short_title VARCHAR(80) NOT NULL,
    description TEXT,
    icon_index SMALLINT CHECK (icon_index IS NULL OR icon_index BETWEEN 0 AND 5),
    selection_mode VARCHAR(20) NOT NULL DEFAULT 'single'
        CHECK (selection_mode IN ('single', 'multiple')),
    max_selections SMALLINT CHECK (max_selections IS NULL OR max_selections >= 1),
    allow_other BOOLEAN NOT NULL DEFAULT FALSE,
    other_label VARCHAR(100),
    media_type VARCHAR(16) NOT NULL DEFAULT 'none'
        CHECK (media_type IN ('none', 'image', 'youtube')),
    media_url TEXT,
    media_caption VARCHAR(255),
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_awards_category_event_slug UNIQUE (fk_id_event, slug),
    CONSTRAINT ck_awards_category_media CHECK (
        (media_type = 'none' AND media_url IS NULL)
        OR (media_type IN ('image', 'youtube') AND media_url IS NOT NULL AND LENGTH(BTRIM(media_url)) > 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_awards_category_event ON fnbrawards.tb_category (fk_id_event, sort_order, id_category);

CREATE TABLE IF NOT EXISTS fnbrawards.tb_nominee (
    id_nominee SERIAL PRIMARY KEY,
    fk_id_category INT NOT NULL REFERENCES fnbrawards.tb_category(id_category) ON DELETE CASCADE,
    slug VARCHAR(120) NOT NULL,
    name VARCHAR(180) NOT NULL,
    detail VARCHAR(300),
    group_label VARCHAR(100),
    media_type VARCHAR(16) NOT NULL DEFAULT 'none'
        CHECK (media_type IN ('none', 'image', 'youtube')),
    media_url TEXT,
    media_caption VARCHAR(255),
    legacy_votes INT NOT NULL DEFAULT 0 CHECK (legacy_votes >= 0),
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_awards_nominee_category_slug UNIQUE (fk_id_category, slug),
    CONSTRAINT ck_awards_nominee_media CHECK (
        (media_type = 'none' AND media_url IS NULL)
        OR (media_type IN ('image', 'youtube') AND media_url IS NOT NULL AND LENGTH(BTRIM(media_url)) > 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_awards_nominee_category ON fnbrawards.tb_nominee (fk_id_category, sort_order, id_nominee);

CREATE TABLE IF NOT EXISTS fnbrawards.tb_ballot (
    id_ballot SERIAL PRIMARY KEY,
    fk_id_event INT NOT NULL REFERENCES fnbrawards.tb_event(id_event) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_awards_ballot_event_user UNIQUE (fk_id_event, fk_id_user)
);

CREATE INDEX IF NOT EXISTS idx_awards_ballot_event ON fnbrawards.tb_ballot (fk_id_event, submitted_at DESC);

CREATE TABLE IF NOT EXISTS fnbrawards.tb_vote (
    id_vote BIGSERIAL PRIMARY KEY,
    fk_id_ballot INT NOT NULL REFERENCES fnbrawards.tb_ballot(id_ballot) ON DELETE CASCADE,
    fk_id_event INT NOT NULL REFERENCES fnbrawards.tb_event(id_event) ON DELETE CASCADE,
    fk_id_category INT NOT NULL REFERENCES fnbrawards.tb_category(id_category) ON DELETE CASCADE,
    fk_id_nominee INT REFERENCES fnbrawards.tb_nominee(id_nominee) ON DELETE CASCADE,
    other_text VARCHAR(150),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_awards_vote_target CHECK (
        (fk_id_nominee IS NOT NULL AND other_text IS NULL)
        OR (fk_id_nominee IS NULL AND other_text IS NOT NULL AND LENGTH(BTRIM(other_text)) > 0)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uk_awards_vote_nominee
    ON fnbrawards.tb_vote (fk_id_ballot, fk_id_category, fk_id_nominee)
    WHERE fk_id_nominee IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uk_awards_vote_other
    ON fnbrawards.tb_vote (fk_id_ballot, fk_id_category)
    WHERE fk_id_nominee IS NULL;
CREATE INDEX IF NOT EXISTS idx_awards_vote_event_category ON fnbrawards.tb_vote (fk_id_event, fk_id_category, fk_id_nominee);

-- Permissão do módulo FNBR Awards no painel administrativo
INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description)
VALUES (
    'awards.manage',
    'FNBR Awards',
    'COMUNIDADE',
    '/awards',
    'Trophy',
    78,
    'community_mgmt',
    'Gestão completa do FNBR Awards: eventos, categorias, indicados com mídias, participantes e resultados'
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission
FROM iam.tb_role r
CROSS JOIN iam.tb_permission p
WHERE r.is_admin AND p.code = 'awards.manage'
ON CONFLICT DO NOTHING;

-- Carga inicial idempotente: só roda se o schema ainda não tiver nenhum evento cadastrado.
-- Inclui o histórico oficial do FNBR Awards 2025 e o rascunho pronto do FNBR Awards 2026 (baseado no template aprovado).
DO $$
DECLARE
    v_ev_2025 INT;
    v_ev_2026 INT;
    v_cat INT;
BEGIN
    IF EXISTS (SELECT 1 FROM fnbrawards.tb_event) THEN
        RETURN;
    END IF;

    -- =========================================================================
    -- EDIÇÃO HISTÓRICA: FNBR AWARDS 2025 (189 respostas do formulário oficial)
    -- =========================================================================
    INSERT INTO fnbrawards.tb_event (
        slug, year, title, subtitle, status, is_featured, results_published,
        allow_vote_edit, require_telegram, legacy_respondents, source_note
    ) VALUES (
        '2025',
        2025,
        'FNBR Awards 2025',
        '189 respostas registradas na edição anterior.',
        'archived',
        FALSE,
        TRUE,
        FALSE,
        TRUE,
        189,
        'Fonte: respostas do formulário FNBR Awards 2025. Nas categorias com seleção múltipla, cada alternativa marcada conta como um voto; os percentuais são calculados sobre os participantes e podem somar mais de 100%.'
    ) RETURNING id_event INTO v_ev_2025;

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2025, 'skin', 'Melhor skin de 2025', 'Melhor skin', 0, 'multiple', 1) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, legacy_votes, sort_order) VALUES
        (v_cat, 'skin-kim-kardashian-iconica', 'Kim Kardashian Icônica', 52, 1),
        (v_cat, 'skin-ghost-face', 'Ghost Face', 46, 2),
        (v_cat, 'skin-scooby-doo', 'Scooby-Doo', 38, 3),
        (v_cat, 'skin-ichigo-kurosaki', 'Ichigo Kurosaki', 24, 4),
        (v_cat, 'skin-snow-miku', 'Snow Miku', 21, 5),
        (v_cat, 'skin-pati-premiere', 'Pati Premiere', 20, 6),
        (v_cat, 'skin-homer-simpson', 'Homer Simpson', 19, 7),
        (v_cat, 'skin-daigo', 'Daigo', 13, 8),
        (v_cat, 'skin-pijaminha-maravilha', 'Pijaminha Maravilha', 12, 9),
        (v_cat, 'skin-abobogata', 'Abobogata', 11, 10),
        (v_cat, 'skin-joana', 'Joana', 11, 11),
        (v_cat, 'skin-leilane', 'Leilane', 9, 12),
        (v_cat, 'skin-marty-mcfly', 'Marty Mcfly', 9, 13),
        (v_cat, 'skin-voyager-sombrio-realidade-suprimida', 'Voyager Sombrio (Realidade Suprimida)', 9, 14),
        (v_cat, 'skin-lexa-alpina', 'Lexa Alpina', 9, 15),
        (v_cat, 'skin-sparx', 'Sparx', 9, 16),
        (v_cat, 'skin-clix', 'Clix', 8, 17),
        (v_cat, 'skin-valentia-lamina-das-sombras', 'Valentia Lâmina das Sombras', 8, 18),
        (v_cat, 'skin-noele', 'Noele', 6, 19),
        (v_cat, 'skin-monica-neves', 'Monica Neves', 6, 20),
        (v_cat, 'skin-jason', 'Jason', 6, 21),
        (v_cat, 'skin-curva-fechada', 'Curva Fechada', 5, 22),
        (v_cat, 'skin-zadie-vanguardista', 'Zadie Vanguardista', 5, 23);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2025, 'season', 'Melhor temporada de 2025', 'Melhor temporada', 1, 'single', 2) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, legacy_votes, sort_order) VALUES
        (v_cat, 'season-c6-mini-2-simpsons', 'Capítulo 6: Temporada Mini 2 (Os Simpsons)', 65, 1),
        (v_cat, 'season-c6-t2-fora-da-lei', 'Capítulo 6: Temporada 2 – Fora da Lei', 33, 2),
        (v_cat, 'season-c6-t1-cacada-oni', 'Capítulo 6: Temporada 1 – Caçada Oni', 26, 3),
        (v_cat, 'season-c6-t3-super', 'Capítulo 6: Temporada 3 – Super', 26, 4),
        (v_cat, 'season-c7-t1-terra-dos-sonhos', 'Capítulo 7: Temporada 1 – Terra dos Sonhos', 22, 5),
        (v_cat, 'season-c6-t4-operacao-explosiva', 'Capítulo 6: Temporada 4 – Operação Explosiva', 12, 6),
        (v_cat, 'season-c6-mini-1-star-wars', 'Capítulo 6: Temporada Mini 1 (Batalha Galáctica | Star Wars)', 5, 7);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2025, 'mode', 'Melhor modo de 2025', 'Melhor modo', 2, 'multiple', 3) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, legacy_votes, sort_order) VALUES
        (v_cat, 'mode-trocacao', 'Trocação', 92, 1),
        (v_cat, 'mode-blitz', 'Blitz', 62, 2),
        (v_cat, 'mode-og', 'OG', 41, 3),
        (v_cat, 'mode-battle-royale', 'Battle Royale', 41, 4),
        (v_cat, 'mode-reload', 'Reload', 36, 5),
        (v_cat, 'mode-delulu', 'Delulu', 35, 6),
        (v_cat, 'mode-salve-o-mundo', 'Salve o Mundo', 31, 7),
        (v_cat, 'mode-ballistic', 'Ballistic', 21, 8),
        (v_cat, 'mode-festival', 'Festival', 17, 9),
        (v_cat, 'mode-lego', 'Lego', 16, 10),
        (v_cat, 'mode-criativo', 'Criativo', 11, 11),
        (v_cat, 'mode-rocket-racing', 'Rocket Racing', 5, 12),
        (v_cat, 'mode-treta-e-tumulto', 'Treta e Tumulto', 4, 13);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2025, 'event', 'Melhor evento de 2025', 'Melhor evento', 3, 'single', 4) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, legacy_votes, sort_order) VALUES
        (v_cat, 'event-hora-zero', 'Hora Zero', 142, 1),
        (v_cat, 'event-saudacoes-alienigenas', 'Saudações, Nossos Conquistadores Alienígenas', 19, 2),
        (v_cat, 'event-daft-punk', 'Evento Musical do Daft Punk', 13, 3),
        (v_cat, 'event-hora-heroica', 'Hora Heroica', 10, 4),
        (v_cat, 'event-sabotagem-estrela-da-morte', 'O Confronto Final: Sabotagem da Estrela da Morte', 5, 5);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2025, 'absurd', 'Absurdo de 2025', 'Absurdo', 4, 'single', 5) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, legacy_votes, sort_order) VALUES
        (v_cat, 'absurd-presentes-chale-2025', 'Presentes não acumularem na Chalé do Festival Invernal 2025', 53, 1),
        (v_cat, 'absurd-mascotes-caros', 'Mascotes caros', 47, 2),
        (v_cat, 'absurd-proibir-drop-som', 'Proibir drop de itens para outras pessoas no Salve o Mundo', 29, 3),
        (v_cat, 'absurd-kim-kardashian', 'Kim Kardashian do neida', 14, 4),
        (v_cat, 'absurd-homer-gigante', 'Homer Simpson gigante de cueca', 13, 5),
        (v_cat, 'absurd-mikuzilla', 'Mikuzilla', 11, 6),
        (v_cat, 'absurd-street-fighter-arcane', 'Retorno de Street Fighter e Arcane', 8, 7),
        (v_cat, 'absurd-darth-vader-ia', 'Darth Vader com voz de IA', 6, 8),
        (v_cat, 'absurd-evento-mp4', 'Evento ao vivo em .mp4 (pré mini-temporada dos Simpsons)', 4, 9),
        (v_cat, 'absurd-darth-jar-jar', 'Darth Jar Jar canonico (vazou primeiro aqui)', 4, 10);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2025, 'admin', 'Adm do povão de 2025', 'Adm do povão', 5, 'single', 6) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, legacy_votes, sort_order) VALUES
        (v_cat, 'admin-c3bola', '@c3bola | C3bola veio', 54, 1),
        (v_cat, 'admin-carboneto', '@carboneto | iannzits', 51, 2),
        (v_cat, 'admin-sefigueredo', '@sefigueredo | Anselmo', 32, 3),
        (v_cat, 'admin-guardaoibot', '@guardaoibot | Guarda OI Shipudden', 19, 4),
        (v_cat, 'admin-luigieiro', 'Luigieiro | Luigi banana', 19, 5),
        (v_cat, 'admin-steininsane', '@SteinInsane | SteinInsane', 14, 6);

    -- =========================================================================
    -- EDIÇÃO ATUAL: FNBR AWARDS 2026 (rascunho em destaque, pronto para revisão)
    -- =========================================================================
    INSERT INTO fnbrawards.tb_event (
        slug, year, title, subtitle, status, is_featured, results_published,
        allow_vote_edit, require_telegram
    ) VALUES (
        '2026',
        2026,
        'FNBR Awards 2026',
        'O melhor de 2026, eleito pela comunidade.',
        'draft',
        TRUE,
        FALSE,
        FALSE,
        TRUE
    ) RETURNING id_event INTO v_ev_2026;

    INSERT INTO fnbrawards.tb_category (
        fk_id_event, slug, title, short_title, icon_index, selection_mode, allow_other, other_label, sort_order
    ) VALUES (
        v_ev_2026, 'skin', 'Melhor skin de 2026', 'Melhor skin', 0, 'multiple', TRUE, 'Digite o nome da skin', 1
    ) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, group_label, sort_order) VALUES
        (v_cat, 'skin-tung-tung-tung-sahur', 'Tung Tung Tung Sahur', 'Colaborações', 1),
        (v_cat, 'skin-ballerina-cappuccina', 'Ballerina Cappuccina', 'Colaborações', 2),
        (v_cat, 'skin-luna-snow', 'Luna Snow', 'Colaborações', 3),
        (v_cat, 'skin-grace-ashcroft', 'Grace Ashcroft', 'Colaborações', 4),
        (v_cat, 'skin-chappell-roan', 'Chappell Roan', 'Colaborações', 5),
        (v_cat, 'skin-laufey', 'Laufey', 'Colaborações', 6),
        (v_cat, 'skin-mordecai', 'Mordecai', 'Colaborações', 7),
        (v_cat, 'skin-pernalonga', 'Pernalonga', 'Colaborações', 8),
        (v_cat, 'skin-ben-tennyson', 'Ben Tennyson', 'Colaborações', 9),
        (v_cat, 'skin-john-wick-desenhado', 'John Wick (Desenhado)', 'Colaborações', 10),
        (v_cat, 'skin-vini-jr', 'Vini Jr.', 'Colaborações', 11),
        (v_cat, 'skin-olivia-rodrigo', 'Olivia Rodrigo', 'Colaborações', 12),
        (v_cat, 'skin-sonic', 'Sonic', 'Colaborações', 13),
        (v_cat, 'skin-crash-bandicoot', 'Crash Bandicoot', 'Colaborações', 14),
        (v_cat, 'skin-freddy-fazbear', 'Freddy Fazbear', 'Colaborações', 15),
        (v_cat, 'skin-monkey-d-luffy', 'Monkey D. Luffy', 'Colaborações', 16),
        (v_cat, 'skin-roronoa-zoro', 'Roronoa Zoro', 'Colaborações', 17),
        (v_cat, 'skin-nico-robin', 'Nico Robin', 'Colaborações', 18),
        (v_cat, 'skin-kasane-teto', 'Kasane Teto', 'Colaborações', 19),
        (v_cat, 'skin-miku-ouro-macico', 'Miku Ouro Maciço', 'Colaborações', 20),
        (v_cat, 'skin-pirata-speedy', 'Pirata Speedy', 'Colaborações', 21),
        (v_cat, 'skin-nikki-obsessao', 'Nikki (Obsessão)', 'Colaborações', 22),
        (v_cat, 'skin-drake', 'Drake', 'Colaborações', 23),
        (v_cat, 'skin-shakira', 'Shakira', 'Colaborações', 24),
        (v_cat, 'skin-kim-kardashian-festiva', 'Kim Kardashian Festiva', 'Colaborações', 25),
        (v_cat, 'skin-saqueador-caveira', 'Saqueador Caveira', 'Trajes originais', 26),
        (v_cat, 'skin-soleil', 'Soleil', 'Trajes originais', 27),
        (v_cat, 'skin-nereida', 'Nereida', 'Trajes originais', 28),
        (v_cat, 'skin-mortuus-x', 'Mortuus X', 'Trajes originais', 29),
        (v_cat, 'skin-n-e-k-o', 'N.E.K.O.', 'Trajes originais', 30),
        (v_cat, 'skin-jules-de-elite', 'Jules de Elite', 'Trajes originais', 31),
        (v_cat, 'skin-a-ordem-reforjada', 'A Ordem (Reforjada)', 'Trajes originais', 32),
        (v_cat, 'skin-slone-c7-t3', 'Slone (C7:T3)', 'Trajes originais', 33),
        (v_cat, 'skin-geno', 'Geno', 'Trajes originais', 34),
        (v_cat, 'skin-wrixel', 'Wrixel', 'Trajes originais', 35),
        (v_cat, 'skin-valentia-caca-tesouros', 'Valentia Caça-tesouros', 'Trajes originais', 36),
        (v_cat, 'skin-charlotte-anime', 'Charlotte (Anime)', 'Trajes originais', 37);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2026, 'season', 'Melhor temporada de 2026', 'Melhor temporada', 1, 'single', 2) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, sort_order) VALUES
        (v_cat, 'season-capitulo-7-temporada-1-terra-dos-sonhos', 'Capítulo 7: Temporada 1 — Terra dos Sonhos', 1),
        (v_cat, 'season-capitulo-7-temporada-2-acerto-de-contas', 'Capítulo 7: Temporada 2 — Acerto de Contas', 2),
        (v_cat, 'season-capitulo-7-temporada-3-no-corre', 'Capítulo 7: Temporada 3 — No Corre', 3),
        (v_cat, 'season-capitulo-7-temporada-4-assuma-o-controle', 'Capítulo 7: Temporada 4 — Assuma o Controle', 4),
        (v_cat, 'season-capitulo-7-temporada-mini-1-cacadores-de-tesouro', 'Capítulo 7: Temporada Mini 1 — Caçadores de Tesouro', 5),
        (v_cat, 'season-fortnite-infinito-temporada-1', 'Fortnite Infinito: Temporada 1', 6);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2026, 'mode', 'Melhor modo de 2026', 'Melhor modo', 2, 'multiple', 3) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, sort_order) VALUES
        (v_cat, 'mode-battle-royale', 'Battle Royale', 1),
        (v_cat, 'mode-trocacao', 'Trocação', 2),
        (v_cat, 'mode-og-raiz', 'OG/Raiz', 3),
        (v_cat, 'mode-reload', 'Reload', 4),
        (v_cat, 'mode-blitz-royale', 'Blitz Royale', 5),
        (v_cat, 'mode-lego-fortnite', 'LEGO Fortnite', 6),
        (v_cat, 'mode-salve-o-mundo', 'Salve o Mundo', 7),
        (v_cat, 'mode-fortnite-festival', 'Fortnite Festival', 8),
        (v_cat, 'mode-criativo', 'Criativo', 9),
        (v_cat, 'mode-arenas-boxfights', 'Arenas Boxfights', 10),
        (v_cat, 'mode-trocacao-em-primeira-pessoa', 'Trocação em Primeira Pessoa', 11),
        (v_cat, 'mode-improviso-da-coroa-fall-guys', 'Improviso da Coroa (Fall Guys)', 12),
        (v_cat, 'mode-ultimato-marvel', 'Ultimato (Marvel)', 13),
        (v_cat, 'mode-horda-impetuosa', 'Horda Impetuosa', 14),
        (v_cat, 'mode-delulu', 'Delulu', 15),
        (v_cat, 'mode-ballistic', 'Ballistic', 16),
        (v_cat, 'mode-rocket-racing', 'Rocket Racing', 17),
        (v_cat, 'mode-palco-de-batalha-festival', 'Palco de Batalha (Festival)', 18);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2026, 'event', 'Melhor evento de 2026', 'Melhor evento', 3, 'single', 4) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, detail, sort_order) VALUES
        (v_cat, 'event-tempestade-de-gelo-og-raiz', 'Tempestade de Gelo — OG/Raiz', '15 de fevereiro', 1),
        (v_cat, 'event-foguete-de-chegada-do-visitante', 'Foguete de Chegada do Visitante', '19 de fevereiro', 2),
        (v_cat, 'event-fragmentado', 'Fragmentado', '5 de junho', 3),
        (v_cat, 'event-hora-da-historia-instavel', 'Hora da História: Instável', '15 de agosto', 4),
        (v_cat, 'event-o-confronto-final-og-raiz', 'O Confronto Final — OG/Raiz', '29 de agosto', 5),
        (v_cat, 'event-sem-tempo', 'Sem Tempo', '5 de dezembro', 6);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2026, 'absurd', 'Absurdo de 2026', 'Absurdo', 4, 'single', 5) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, detail, sort_order) VALUES
        (v_cat, 'absurd-inflacao-dos-v-bucks', 'Inflação dos V-Bucks', 'Pagar o mesmo para receber menos V-Bucks', 1),
        (v_cat, 'absurd-passe-de-batalha-sem-lucro', 'Passe de Batalha sem lucro', 'Redução dos V-Bucks concedidos', 2),
        (v_cat, 'absurd-clube-fortnite-dando-apenas-800-v-bucks', 'Clube Fortnite dando apenas 800 V-Bucks', 'Mudança realizada durante o ano', 3),
        (v_cat, 'absurd-fim-dos-trajes-do-clube-fortnite', 'Fim dos trajes do Clube Fortnite', 'Encerramento do benefício', 4),
        (v_cat, 'absurd-epic-games-demitindo-mais-de-mil-funcionarios', 'Epic Games demitindo mais de mil funcionários', 'Demissões de março', 5),
        (v_cat, 'absurd-enterro-dos-modos-do-fortnite', 'Enterro dos modos do Fortnite', 'Encerramento de Ballistic, Rocket Racing e Palco de Batalha', 6),
        (v_cat, 'absurd-tung-tung-tung-sahur-no-fortnite', 'Tung Tung Tung Sahur no Fortnite', 'A chegada dos Brainrots', 7),
        (v_cat, 'absurd-token-pirata-impossivel-de-encontrar', 'Token Pirata impossível de encontrar', 'Probabilidade original de 1 em 137.500', 8),
        (v_cat, 'absurd-traje-dourado-aleatorio-sem-possibilidade-de-troca', 'Traje Dourado aleatório sem possibilidade de troca', 'Não poder escolher a recompensa', 9),
        (v_cat, 'absurd-drake-sendo-o-capitao-x', 'Drake sendo o Capitão X', 'Revelação da identidade do personagem', 10),
        (v_cat, 'absurd-og-raiz-entrando-em-hiato-ate-2027', 'OG/Raiz entrando em hiato até 2027', 'Encerramento da era original', 11),
        (v_cat, 'absurd-depresso-prometido-e-nao-entregue', 'Depresso prometido e não entregue', 'Colaboração com Palworld', 12);

    INSERT INTO fnbrawards.tb_category (fk_id_event, slug, title, short_title, icon_index, selection_mode, sort_order)
    VALUES (v_ev_2026, 'admin', 'Adm do povão de 2026', 'Adm do povão', 5, 'single', 6) RETURNING id_category INTO v_cat;
    INSERT INTO fnbrawards.tb_nominee (fk_id_category, slug, name, detail, sort_order) VALUES
        (v_cat, 'admin-c3bola-veio', 'C3bola veio', '@c3bola', 1),
        (v_cat, 'admin-iannzits', 'iannzits', '@carboneto', 2),
        (v_cat, 'admin-anselmo', 'Anselmo', '@sefigueredo', 3),
        (v_cat, 'admin-guarda-oi-shipudden', 'Guarda OI Shipudden', '@guardaoibot', 4),
        (v_cat, 'admin-luigi-banana', 'Luigi banana', '@luigieiro', 5),
        (v_cat, 'admin-steininsane', 'SteinInsane', '@SteinInsane', 6);
END $$;
