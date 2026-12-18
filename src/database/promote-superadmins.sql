-- ==============================================================================
-- Script idempotente para promover contas Telegram a SuperAdmin sem resetar o banco.
-- Uso em produção: psql -d <DB_NAME> -f database/promote-superadmins.sql
-- ==============================================================================
DO $$
DECLARE
    v_user_id UUID;
    v_owner_role_id INT;
    v_telegram_id TEXT;
BEGIN
    SELECT id_role INTO v_owner_role_id FROM iam.tb_role WHERE is_owner LIMIT 1;
    IF v_owner_role_id IS NULL THEN
        RAISE EXCEPTION 'Papel SuperAdmin (is_owner = TRUE) não encontrado em iam.tb_role.';
    END IF;

    FOREACH v_telegram_id IN ARRAY ARRAY['121823278', '134632851', '1076700588']
    LOOP
        SELECT fk_id_user INTO v_user_id
        FROM iam.tb_user_identity
        WHERE provider = 'telegram' AND provider_user_id = v_telegram_id;

        IF v_user_id IS NULL THEN
            INSERT INTO iam.tb_user (fk_id_role, status, metadata)
            VALUES (v_owner_role_id, 'active', '{"real_name": "SuperAdmin"}'::jsonb)
            RETURNING id_user INTO v_user_id;

            INSERT INTO iam.tb_user_identity (fk_id_user, provider, provider_user_id, provider_data)
            VALUES (
                v_user_id,
                'telegram',
                v_telegram_id,
                jsonb_build_object('id', v_telegram_id::bigint, 'first_name', 'SuperAdmin')
            );
            RAISE NOTICE 'Criada conta SuperAdmin para Telegram ID %.', v_telegram_id;
        ELSE
            UPDATE iam.tb_user
            SET fk_id_role = v_owner_role_id, status = 'active', updated_at = NOW()
            WHERE id_user = v_user_id;
            RAISE NOTICE 'Promovida conta existente (%) para SuperAdmin.', v_telegram_id;
        END IF;
    END LOOP;
END $$;
