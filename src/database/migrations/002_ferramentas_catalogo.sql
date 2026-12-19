-- Menu Ferramentas e catálogo de cosméticos. Aditiva e repetível.

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('tools.fabric', 'Fabric', 'FERRAMENTAS', '/ferramentas/fabric', 'Layers', 80, 'tools', 'Criação e publicação dos modelos de imagem dos bots'),
('tools.media',  'Mídias', 'FERRAMENTAS', '/ferramentas/midias', 'Images', 81, 'tools', 'Consulta ao catálogo de cosméticos e às suas imagens')
ON CONFLICT (code) DO NOTHING;
INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code IN ('tools.fabric', 'tools.media')
ON CONFLICT DO NOTHING;

-- Todas as imagens de um cosmético, com a função que a origem dá a cada uma. Só o endereço: os arquivos ficam na origem.
CREATE TABLE IF NOT EXISTS cosmetics.tb_cosmetic_image (
    fk_id_cosmetic INT NOT NULL REFERENCES cosmetics.tb_cosmetic(id_cosmetic) ON DELETE CASCADE,
    role VARCHAR(50) NOT NULL,              -- 'smallIcon', 'icon', 'featured', 'small', 'large', 'wide', 'albumArt'
    url TEXT NOT NULL,
    PRIMARY KEY (fk_id_cosmetic, role)
);

-- Uma linha por arquivo importado: `processed` permite continuar de onde parou.
CREATE TABLE IF NOT EXISTS cosmetics.tb_cosmetic_import (
    id_import SERIAL PRIMARY KEY,
    source VARCHAR(50) NOT NULL,
    file_hash CHAR(64) NOT NULL,
    total INT NOT NULL,
    processed INT NOT NULL DEFAULT 0,
    inserted INT NOT NULL DEFAULT 0,
    updated INT NOT NULL DEFAULT 0,
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMPTZ,
    CONSTRAINT uk_cosmetic_import UNIQUE (source, file_hash)
);
