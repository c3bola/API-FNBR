import { Router } from 'express';
import { route } from '../../shared/http';
import { CosmeticFilters, cosmeticsService } from './cosmetics.service';

const cosmeticsRoutes = Router();

cosmeticsRoutes.get('/cosmetics', route((request) => cosmeticsService.search(request.query as unknown as CosmeticFilters)));
cosmeticsRoutes.get('/cosmetics/filters', route(() => cosmeticsService.filters()));
cosmeticsRoutes.get('/cosmetics/:cosmeticId', route((request) => cosmeticsService.get(Number(request.params.cosmeticId))));

export { cosmeticsRoutes };
