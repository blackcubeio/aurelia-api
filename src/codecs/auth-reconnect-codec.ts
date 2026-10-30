import { resolve } from 'aurelia';
import { ICodec, IHttpRequest } from '../interfaces/api';
import { IApiService } from '../services/api-service';

/** The reserved field the socket message carries a freshly refreshed token in — the server adopts it (see
 * `@blackcube/nestjs-socketio-rest`, `SOCKET_BEARER_FIELD`). The two packages hold the same literal by convention. */
const BEARER_FIELD = '__bearerToken';

/** Refresh the access token when it expires within this margin (ms), unless the configuration gives another. */
const DEFAULT_MARGIN = 60_000;

/** The expiry (ms epoch) of a JWT, read from its `exp` claim WITHOUT verifying the signature (the server does); null
 * when the token is absent or unreadable. */
function tokenExpiry(token: string | null): number | null {
    if (token === null || token === '') {
        return null;
    }
    const payload = token.split('.')[1];
    if (payload === undefined) {
        return null;
    }
    try {
        const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
        return typeof json.exp === 'number' ? json.exp * 1000 : null;
    } catch {
        return null;
    }
}

/** How an application wires the codec — both callbacks optional. */
export interface IAuthReconnectConfig {
    /** Refresh the access token and RESOLVE WITH THE FRESH ONE. Default: the api's `refreshToken()` (POST
     * `auth.refreshUrl`). An application that keeps a store/cookie gives its own here (it persists, then resolves).
     * ⚠️ It MUST NOT re-enter the global codecs (no `api.url(...)`): that would make this codec refresh its own refresh
     * — a loop. Go through `api.refreshToken()` or a direct transport. */
    refresh?: () => Promise<string>;
    /** Called when the refresh fails (the session is over), before the request is rejected. */
    logout?: () => void;
    /** Refresh the token when it expires within this margin (ms); default 60 000. */
    margin?: number;
}

/**
 * Keeps a long-lived socket — and the HTTP calls — authenticated WITHOUT reconnecting. On each request, when the bearer
 * `AuthCodec` has just put on the context is close to expiring, it refreshes, puts the fresh bearer back (for HTTP), and
 * carries it to the server in the socket message (`__bearerToken`, adopted by `@blackcube/nestjs-socketio-rest` so the
 * socket stops presenting an expired token). A failed refresh calls `logout` (when given) and REJECTS the request — the
 * application catches it. Deploy it AFTER `AuthCodec` in the codecs, so it reads the bearer that codec posted.
 */
export class AuthReconnectCodec implements ICodec {
    public constructor(
        private readonly config: IAuthReconnectConfig,
        private readonly api: IApiService = resolve(IApiService),
    ) {
    }

    public encode(ctx: IHttpRequest): Promise<IHttpRequest> {
        const token = this.bearerOf(ctx);
        const expiry = tokenExpiry(token);
        const margin = this.config.margin ?? DEFAULT_MARGIN;

        if (expiry === null || Date.now() < expiry - margin) {
            return Promise.resolve(ctx);
        }

        const refresh = this.config.refresh ?? ((): Promise<string> => this.api.refreshToken());

        return refresh().then(
            (fresh) => this.withBearer(ctx, fresh),
            (error: unknown) => {
                if (this.config.logout !== undefined) {
                    this.config.logout();
                }
                return Promise.reject(error);
            },
        );
    }

    /** The bearer token `AuthCodec` put on the context (either header case), null when there is none. */
    private bearerOf(ctx: IHttpRequest): string | null {
        const header = ctx.headers.Authorization ?? ctx.headers.authorization;
        return typeof header === 'string' && header.startsWith('Bearer ')
            ? header.slice('Bearer '.length)
            : null;
    }

    /** The context with the fresh bearer on its header (for HTTP) and in `socketExtra` (for the socket message). */
    private withBearer(ctx: IHttpRequest, token: string): IHttpRequest {
        return {
            ...ctx,
            headers: {
                ...ctx.headers,
                Authorization: `Bearer ${token}`,
            },
            socketExtra: {
                ...ctx.socketExtra,
                [BEARER_FIELD]: token,
            },
        };
    }
}
