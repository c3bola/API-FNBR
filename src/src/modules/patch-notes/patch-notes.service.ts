import { pool } from '../../infra/database/postgres.config';
import { Queryable, transaction } from '../../infra/database/transaction';
import { HttpError } from '../../shared/http';

/** A ordem é a das versões e a dos itens na nota. */
const PROJECTS = ['api', 'gateway', 'panel', 'fortcards', 'elementario', 'awards'] as const;
export type PatchNoteProject = typeof PROJECTS[number];

interface PatchChange { title: string; before?: string; now: string; link?: { label: string; route: string; query?: Record<string, string> } }
interface Content { todo: string[]; news: PatchChange[]; rules: PatchChange[]; fixes: PatchChange[] }
interface DeployNote extends Partial<Content> { date: string; title: string; summary: string; version: string }
interface Edit extends Content { revision: number; title: string; summary: string }
interface Row {
  id: string; date: string; title: string; summary: string; revision: number; editedAt: Date | null; content: Content | null;
  parts: { project: PatchNoteProject; version: string; content: Content; isMerged: boolean }[];
}

const PAGE_SIZE = 20;
const contentOf = ({ todo = [], news = [], rules = [], fixes = [] }: Partial<Content>): Content => ({ todo, news, rules, fixes });

const SELECT = `SELECT n.id_note AS id, n.note_date::text AS date, n.title, n.summary, n.revision, n.edited_at AS "editedAt", n.content,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('project', p.project, 'version', p.version, 'content', p.content, 'isMerged', p.is_merged)), '[]')
     FROM audit.tb_patch_note_part p WHERE p.fk_id_note = n.id_note) AS parts
  FROM audit.tb_patch_note n`;

/** O texto corrigido no painel, se houver, mais o que os projetos publicados depois da correção trouxeram. */
function view({ content, parts, ...note }: Row) {
  const ordered = [...parts].sort((a, b) => PROJECTS.indexOf(a.project) - PROJECTS.indexOf(b.project));
  const sources = [...(content ? [content] : []), ...ordered.filter((part) => !part.isMerged).map((part) => part.content)];
  return {
    ...note, versions: ordered.map(({ project, version }) => ({ project, version })),
    todo: sources.flatMap((item) => item.todo), news: sources.flatMap((item) => item.news), rules: sources.flatMap((item) => item.rules), fixes: sources.flatMap((item) => item.fixes),
  };
}

/**
 * O que mudou em cada entrega. Cada projeto registra a sua parte no deploy, com o mesmo identificador, e as partes formam uma nota só:
 * ela mostra apenas o que já está no ar.
 */
class PatchNotesService {
  async list(search: string, page: number) {
    const term = search.trim();
    const { rows } = await pool.query<Row>(
      `${SELECT} WHERE $1::text IS NULL OR n.id_note ILIKE $1 OR n.title ILIKE $1 OR n.summary ILIKE $1 OR n.content::text ILIKE $1
         OR EXISTS (SELECT 1 FROM audit.tb_patch_note_part p WHERE p.fk_id_note = n.id_note AND NOT p.is_merged AND p.content::text ILIKE $1)
       ORDER BY n.note_date DESC, n.created_at DESC, n.id_note LIMIT $2 OFFSET $3`,
      [term ? `%${term.replace(/[\\%_]/g, '\\$&')}%` : null, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE]);
    return { notes: rows.slice(0, PAGE_SIZE).map(view), hasMore: rows.length > PAGE_SIZE };
  }

  save(noteId: string, { revision, title, summary, ...content }: Edit) {
    return transaction(async (client) => {
      const current = await this.lock(client, noteId);
      if (!current) throw new HttpError(404, 'Patch note não encontrado.');
      if (current.revision !== revision) throw new HttpError(409, 'Esta nota mudou enquanto você editava. Abra de novo para não perder o que entrou.');
      await client.query(
        `UPDATE audit.tb_patch_note SET title = $2, summary = $3, content = $4, edited_at = NOW(), revision = revision + 1 WHERE id_note = $1`,
        [noteId, title.trim(), summary.trim(), JSON.stringify(contentOf(content))]);
      await client.query('UPDATE audit.tb_patch_note_part SET is_merged = TRUE WHERE fk_id_note = $1', [noteId]);
      return view((await client.query<Row>(`${SELECT} WHERE n.id_note = $1`, [noteId])).rows[0]);
    });
  }

  register(noteId: string, project: PatchNoteProject, note: DeployNote) {
    return transaction(async (client) => {
      const created = (await client.query(
        `INSERT INTO audit.tb_patch_note (id_note, note_date, title, summary) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [noteId, note.date, note.title, note.summary])).rowCount === 1;
      const current = await this.lock(client, noteId);
      const { rows: [part] } = await client.query<{ isMerged: boolean }>(
        `INSERT INTO audit.tb_patch_note_part AS p (fk_id_note, project, version, content) VALUES ($1, $2, $3, $4)
         ON CONFLICT (fk_id_note, project) DO UPDATE SET version = EXCLUDED.version, content = EXCLUDED.content
         WHERE (p.version, p.content) IS DISTINCT FROM (EXCLUDED.version, EXCLUDED.content) RETURNING is_merged AS "isMerged"`,
        [noteId, project, note.version, JSON.stringify(contentOf(note))]);
      const header = !created && !current?.isEdited && (await client.query(
        `UPDATE audit.tb_patch_note SET note_date = $2, title = $3, summary = $4 WHERE id_note = $1 AND (note_date, title, summary) IS DISTINCT FROM ($2::date, $3, $4)`,
        [noteId, note.date, note.title, note.summary])).rowCount === 1;
      if (created) return { result: 'created' };
      if (!part && !header) return { result: 'unchanged' };
      await client.query('UPDATE audit.tb_patch_note SET revision = revision + 1 WHERE id_note = $1', [noteId]);
      return { result: part?.isMerged ? 'kept' : 'updated' };
    });
  }

  private async lock(client: Queryable, noteId: string): Promise<{ revision: number; isEdited: boolean } | undefined> {
    return (await client.query('SELECT revision, content IS NOT NULL AS "isEdited" FROM audit.tb_patch_note WHERE id_note = $1 FOR UPDATE', [noteId])).rows[0];
  }
}

export const patchNotesService = new PatchNotesService();
