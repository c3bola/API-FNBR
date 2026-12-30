import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { HttpError } from '../../shared/http';
import { getJwtSecret } from '../../shared/jwt-secret';
import { SITE_SCOPE } from '../../shared/middlewares/auth.middleware';
import { AuthRepository, AuthUser } from './auth.repository';
import { verifyGoogleCredential } from './google-identity';
import { VerifiedTelegramUser, verifyTelegramIdToken } from './telegram-identity';
import { exchangeCode } from '../twitch/twitch.client';
import { appVersion } from '../../shared/version';

const MAX_LOGIN_AGE_SECONDS = 24 * 60 * 60;
const DEV_TELEGRAM_ID = '121823278'; // Conta SuperAdmin criada por iam.sql

export interface TelegramAuthData {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  auth_date: number;
  hash: string;
}

export type TelegramLoginInput = TelegramAuthData | { id_token?: string };

interface SessionPermission { code: string; label: string; section: string; route: string; icon: string }

export class AuthService {
  private readonly jwtSecret = getJwtSecret();

  constructor(private readonly authRepository = new AuthRepository()) {}

  async authenticate(data: TelegramLoginInput) {
    const verified = await this.resolveTelegramLogin(data);
    const account = await this.authRepository.ensureTelegramUser(verified);
    return {
      token: this.issueToken({ id_user: account.userId, role_name: account.roleName, status: account.status }, 'telegram'),
      user: {
        id: account.userId,
        name: verified.firstName,
        username: verified.username || '',
        avatar_url: verified.photoUrl || '',
        role: account.roleName,
      },
    };
  }

  /** Aceita o novo OpenID Connect (id_token) e mantém compatibilidade com o widget clássico (HMAC). */
  async resolveTelegramLogin(data: TelegramLoginInput): Promise<VerifiedTelegramUser> {
    if (data && typeof (data as { id_token?: unknown }).id_token === 'string') {
      return verifyTelegramIdToken((data as { id_token: string }).id_token);
    }
    const legacy = data as TelegramAuthData;
    this.assertTelegramLogin(legacy);
    return {
      id: legacy.id,
      firstName: legacy.first_name,
      lastName: legacy.last_name,
      username: legacy.username,
      photoUrl: legacy.photo_url,
    };
  }

  /** Login do Elementário. A conta nova nasce com o papel padrão, sem acesso ao painel. */
  async authenticateGoogle(credential: unknown) {
    const google = await verifyGoogleCredential(credential);
    const user = await this.authRepository.findUserByProvider('google', google.id)
      ?? await this.authRepository.createUserWithProvider('google', google.id, { name: google.name, photoUrl: google.photoUrl });
    return { token: this.issueToken(user, 'google'), user: this.toUser(user) };
  }

  /** Login dos sites pela Twitch, com o código que ela devolve à página de retorno. */
  async authenticateTwitch(data: { code?: unknown; redirectUri?: unknown } | undefined) {
    const { user: twitch } = await exchangeCode(data?.code, data?.redirectUri);
    const user = await this.authRepository.findUserByProvider('twitch', twitch.id)
      ?? await this.authRepository.createUserWithProvider('twitch', twitch.id, { username: twitch.login, name: twitch.name, photoUrl: twitch.photoUrl });
    return { token: this.issueToken(user, 'twitch'), user: this.toUser(user) };
  }

  /** Só existe em desenvolvimento: aceita a identidade informada sem consultar o provedor. */
  async authenticateProvider(provider: string, payload: { providerUserId?: string; username?: string; email?: string }) {
    if (!payload?.providerUserId) throw new HttpError(400, 'providerUserId é obrigatório.');
    const user = await this.authRepository.findUserByProvider(provider, payload.providerUserId)
      ?? await this.authRepository.createUserWithProvider(provider, payload.providerUserId, payload);
    return { token: this.issueToken(user, provider), user: this.toUser(user) };
  }

  /** Só existe em desenvolvimento: entra com a conta semeada, usando o papel gravado no banco. */
  async mockLogin() {
    const user = await this.authRepository.findUserByProvider('telegram', process.env.DEV_LOGIN_TELEGRAM_ID || DEV_TELEGRAM_ID);
    if (!user) throw new HttpError(404, 'A conta de desenvolvimento não existe. Recrie o banco com npm run db:reset.');
    return { success: true, token: this.issueToken(user, 'telegram'), user: this.toUser(user) };
  }

  async getSessionContext(userId: string) {
    const row = await this.authRepository.getUserSessionData(userId);
    if (!row) return null;
    return {
      system: { name: 'FNBR', ...appVersion },
      user: {
        id: row.id_user,
        name: row.first_name,
        username: row.username,
        avatar_url: row.photo_url,
        role: row.role_name,
        is_admin: row.is_admin,
        is_owner: Boolean(row.is_owner),
      },
      notifications_count: 0,
      bots_access: row.bots,
      navigation: this.buildNavigation(row.permissions),
      permissions: (row.permissions as SessionPermission[]).map((permission) => permission.code),
    };
  }

  issueToken(user: Pick<AuthUser, 'id_user' | 'role_name' | 'status'>, provider: string): string {
    if (user.status !== 'active') throw new HttpError(403, 'Esta conta está suspensa.');
    return jwt.sign({ sub: user.id_user, provider, role: user.role_name }, this.jwtSecret, { expiresIn: '8h' });
  }

  /**
   * Sessão dos sites: dura até a pessoa sair, porque o site a renova a cada dia de uso. Vale só para as rotas `/me` (`memberAuth`);
   * o painel a recusa, então uma cópia dela não abre a administração. A conta continua sendo conferida no banco a cada pedido.
   */
  siteToken(userId: string, provider: string): string {
    return jwt.sign({ sub: userId, provider, scope: SITE_SCOPE }, this.jwtSecret, { expiresIn: '365d' });
  }

  private toUser(user: AuthUser) {
    return { id: user.id_user, name: user.name, username: user.username, avatar_url: user.avatar_url, role: user.role_name };
  }

  /** Um item por tela: permissões que abrem a mesma rota (a mãe e as filhas) viram uma entrada só. */
  private buildNavigation(permissions: SessionPermission[]) {
    const sections = new Map<string, { section: string; items: object[] }>();
    const seen = new Set<string>();
    for (const permission of permissions) {
      if (seen.has(permission.route)) continue;
      seen.add(permission.route);
      const section = sections.get(permission.section) ?? { section: permission.section, items: [] };
      section.items.push({
        label: permission.label, icon: permission.icon, route: permission.route, permission: permission.code,
      });
      sections.set(permission.section, section);
    }
    return [...sections.values()];
  }

  /** https://core.telegram.org/widgets/login#checking-authorization */
  assertTelegramLogin(data: TelegramAuthData): void {
    // O BotFather libera o login por domínio: o painel e o site podem usar bots diferentes.
    const botTokens = [process.env.TELEGRAM_BOT_TOKEN, process.env.ELEMENTARIO_BOT_TOKEN, process.env.AWARDS_BOT_TOKEN]
      .map((token) => token?.trim())
      .filter((token): token is string => !!token);
    // Com o token vazio a assinatura seria calculável por qualquer pessoa.
    if (!botTokens.length) throw new HttpError(503, 'O login pelo Telegram não está configurado.');
    const { hash, ...fields } = data ?? {};
    const signed = Object.entries(fields)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => `${key}=${value}`)
      .sort()
      .join('\n');
    const received = Buffer.from(typeof hash === 'string' ? hash : '', 'hex');
    const isValid = botTokens.some((botToken) => {
      const expected = crypto.createHmac('sha256', crypto.createHash('sha256').update(botToken).digest()).update(signed).digest();
      return received.length === expected.length && crypto.timingSafeEqual(received, expected);
    });
    if (!isValid) {
      throw new HttpError(401, 'Assinatura do Telegram inválida.');
    }
    const age = Date.now() / 1000 - Number(data.auth_date);
    if (!(age < MAX_LOGIN_AGE_SECONDS)) throw new HttpError(401, 'Este login expirou. Entre novamente.');
  }
}
