import { Router } from 'express';
import { HttpError, route } from '../../shared/http';
import { currentUserId } from '../../shared/middlewares/admin.middleware';
import { authMiddleware } from '../../shared/middlewares/auth.middleware';
import { AuthService } from './auth.service';

const authService = new AuthService();
const authRoutes = Router();

authRoutes.post('/telegram', route((request) => authService.authenticate(request.body)));
authRoutes.post('/google', route((request) => authService.authenticateGoogle(request.body?.credential)));
authRoutes.post('/twitch', route((request) => authService.authenticateTwitch(request.body)));
if (process.env.NODE_ENV === 'development') {
  authRoutes.post('/mock', route(() => authService.mockLogin()));
  authRoutes.post('/:provider', route((request) => authService.authenticateProvider(request.params.provider, request.body)));
}
authRoutes.get('/me', authMiddleware, route(async (request) => {
  const session = await authService.getSessionContext(currentUserId(request));
  if (!session) throw new HttpError(404, 'Usuário não encontrado ou inativo.');
  return session;
}));

export { authRoutes, authService };
