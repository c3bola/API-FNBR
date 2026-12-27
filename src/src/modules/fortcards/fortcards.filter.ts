import { pool } from '../../infra/database/postgres.config';

export interface Page { page?: number; pageSize?: number }

/** Condições montadas em partes, cada valor com o próprio parâmetro. */
export class Filter {
  readonly values: unknown[] = [];
  private readonly parts: string[] = [];

  add(value: unknown, condition: (parameter: string) => string): this {
    if (value !== undefined && value !== null && value !== '') this.parts.push(condition(`$${this.values.push(value)}`));
    return this;
  }

  get where(): string {
    return this.parts.length ? `WHERE ${this.parts.join(' AND ')}` : '';
  }

  /** Uma página e o total, com os mesmos filtros. */
  async page<T extends object = any>(select: string, from: string, order: string, { page = 1, pageSize = 40 }: Page) {
    const [total, items] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS total ${from} ${this.where}`, this.values),
      pool.query<T>(`SELECT ${select} ${from} ${this.where} ORDER BY ${order} LIMIT ${Number(pageSize)} OFFSET ${(Number(page) - 1) * Number(pageSize)}`, this.values),
    ]);
    return { items: items.rows, total: total.rows[0].total as number };
  }
}
