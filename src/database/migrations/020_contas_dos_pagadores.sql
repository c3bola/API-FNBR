-- Contas de onde saem os Pix do Clubinho, ligadas a quem paga por elas. O Mercado Pago não informa nome nem CPF num Pix
-- de outro banco, mas informa a conta de origem: depois que a equipe diz de quem ela é, os próximos são reconhecidos.
-- Aditiva e repetível; compatível com a versão anterior da API.

CREATE TABLE IF NOT EXISTS economy.tb_mp_payer_account (
    id_payer_account UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    account_key CHAR(64) NOT NULL UNIQUE,   -- Hash com segredo de banco, agência e conta: o número não é guardado
    label VARCHAR(200) NOT NULL,            -- Ex.: Banco Inter S.A. · conta ••••1234
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_linked_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL, -- Nulo: a própria pessoa, ao escolher o plano
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_mp_payer_account_user ON economy.tb_mp_payer_account (fk_id_user);

ALTER TABLE economy.tb_mp_pix_payment ADD COLUMN IF NOT EXISTS payer_account_key CHAR(64);
ALTER TABLE economy.tb_mp_pix_payment ADD COLUMN IF NOT EXISTS payer_account_label VARCHAR(200);
CREATE INDEX IF NOT EXISTS idx_mp_pix_account ON economy.tb_mp_pix_payment (payer_account_key) WHERE payer_account_key IS NOT NULL;
