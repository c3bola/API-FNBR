import { Router } from 'express';
import { route } from '../../shared/http';
import { PatchNoteProject, patchNotesService } from './patch-notes.service';

const patchNotesRoutes = Router();

patchNotesRoutes.get('/patch-notes', route(({ query }) => patchNotesService.list(typeof query.search === 'string' ? query.search : '', Number(query.page ?? 1))));
patchNotesRoutes.put('/patch-notes/:noteId', route(({ params, body }) => patchNotesService.save(params.noteId, body)));
patchNotesRoutes.put('/deploy-notes/:noteId/:project', route(({ params, body }) => patchNotesService.register(params.noteId, params.project as PatchNoteProject, body)));

export { patchNotesRoutes };
