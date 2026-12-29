import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';
import { clubPlansService } from './club-plans.service';
import { vipsService } from './vips.service';

/** Dias em que o preço do pedido fica travado, para o Pix ter tempo de chegar. */
const VALID_DAYS = 3;

export interface UpgradeOrder { id: string; planId: number; planName: string; months: number; price: number; expiresAt: Date }

const OPEN = `
  SELECT o.id_order AS id, o.fk_id_plan AS "planId", p.name AS "planName", o.months, o.price::float8 AS price, o.expires_at AS "expiresAt"
  FROM economy.tb_club_upgrade_order o JOIN economy.tb_club_plan p ON p.id_plan = o.fk_id_plan
  WHERE o.fk_id_user = $1 AND o.status = 'pending' AND o.expires_at > NOW()`;

/** Pedido de upgrade: a pessoa escolhe o plano e os meses, vê o valor e paga; o Pix recebido confirma sozinho (`mercado-pago.service.ts`). */
class ClubUpgradeOrders {
  async open(userId: string, db: Queryable = pool): Promise<UpgradeOrder | null> {
    return (await db.query(OPEN, [userId])).rows[0] ?? null;
  }

  async create(userId: string, planId: number, months: number): Promise<UpgradeOrder> {
    return transaction(async (client) => {
      await client.query('SELECT 1 FROM iam.tb_user WHERE id_user = $1 FOR UPDATE', [userId]);
      const option = (await vipsService.upgrades(userId, client)).find((item) => item.planId === planId);
      const period = option?.periods.find((item) => item.months === months);
      if (!period) throw new HttpError(409, 'Este upgrade não está disponível. Confira os planos e os meses que faltam na sua assinatura.');
      await clubPlansService.forPayment(client, userId, planId);
      await this.cancel(userId, client);
      await client.query(
        `INSERT INTO economy.tb_club_upgrade_order (fk_id_user, fk_id_plan, months, price, expires_at) VALUES ($1, $2, $3, $4, NOW() + MAKE_INTERVAL(days => $5))`,
        [userId, planId, months, period.price, VALID_DAYS]);
      return (await this.open(userId, client))!;
    });
  }

  async cancel(userId: string, db: Queryable = pool): Promise<void> {
    await db.query(`UPDATE economy.tb_club_upgrade_order SET status = 'cancelled', updated_at = NOW() WHERE fk_id_user = $1 AND status = 'pending'`, [userId]);
  }

  async settle(orderId: string, paymentRecordId: string, db: Queryable): Promise<void> {
    await db.query(`UPDATE economy.tb_club_upgrade_order SET status = 'paid', fk_id_mp_payment = $2, updated_at = NOW() WHERE id_order = $1 AND status = 'pending'`, [orderId, paymentRecordId]);
  }
}

export const clubUpgradeOrders = new ClubUpgradeOrders();
