import 'reflect-metadata';
import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Injectable,
    Module,
    Param,
    Post,
    Query,
    Req,
    Res,
    UnprocessableEntityException,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { type OnGatewayConnection, type OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';
import {
    type ISocketIOBearer,
    RestSocketBridge,
    SocketIOBearer,
    SocketIOBearerController,
    SocketIOBearerGuard,
    SocketIOBearerPublic,
    SocketIOEnable,
    SocketIORestModule,
    refreshCookie,
} from '@blackcube/nestjs-socketio-rest';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Namespace, Socket } from 'socket.io';

/**
 * THE SERVER OF THE TESTS OF @blackcube/aurelia-api — a real NestJS application on Express, its routes served on REST
 * AND on Socket.IO by @blackcube/nestjs-socketio-rest, its bearer checked on both: what the client talks to in an
 * application. Started by `test/global-setup.ts`, on a free port it writes on its standard output (`READY <port>`).
 */

/** The identity of a valid access token: its account and the token itself — what tells a refreshed token apart. */
interface IAccount {
    id: string;
    token: string;
}

/** The headers a response sets, on REST (Express) as on the socket (the response of the bridge). */
interface IHeaderSetter {
    setHeader(name: string, value: string): unknown;
}

/** One part of a JWT, base64url. */
function encodePart(part: object): string {
    return Buffer.from(JSON.stringify(part)).toString('base64url');
}

/** An access token shaped as a JWT — the client reads its `exp` —, expiring in `ttl` seconds (negative: already expired).
 * Not signed: the server of the tests keeps the ones it issued. */
function accessTokenOf(account: string, ttl: number): string {
    const header = encodePart({ alg: 'none', typ: 'JWT' });
    const payload = encodePart({ sub: account, exp: Math.floor(Date.now() / 1000) + ttl, jti: randomUUID() });

    return `${header}.${payload}.test`;
}

/** The tokens of the application: an access token is valid while it has not expired, a refresh token while it is
 * known; each refresh is counted. */
@SocketIOBearer()
@Injectable()
class Tokens implements ISocketIOBearer<IAccount> {
    private readonly accountOfRefresh = new Map<string, string>();
    private refreshes = 0;

    issueRefresh(account: string): string {
        const refreshToken = randomUUID();

        this.accountOfRefresh.set(refreshToken, account);

        return refreshToken;
    }

    countRefreshes(): number {
        return this.refreshes;
    }

    verify(accessToken: string): Promise<IAccount | null> {
        let identity: IAccount | null = null;
        const payload = accessToken.split('.')[1];

        if (payload !== undefined) {
            try {
                const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { sub?: string; exp?: number };

                if (typeof claims.sub === 'string' && typeof claims.exp === 'number' && claims.exp * 1000 > Date.now()) {
                    identity = { id: claims.sub, token: accessToken };
                }
            } catch {
                identity = null;
            }
        }

        return Promise.resolve(identity);
    }

    refresh(refreshToken: string): Promise<string | null> {
        const account = this.accountOfRefresh.get(refreshToken);
        let accessToken: string | null = null;

        if (account !== undefined) {
            this.refreshes += 1;
            accessToken = accessTokenOf(account, 3600);
        }

        return Promise.resolve(accessToken);
    }
}

/** The login of the application (REST only): an access token expiring in `ttl` seconds, the refresh cookie. */
@Controller('auth')
class LoginController {
    constructor(
        private readonly tokens: Tokens,
    ) {
    }

    @SocketIOBearerPublic()
    @Post('login')
    @HttpCode(200)
    login(@Body() credentials: { account: string; ttl: number }, @Res({ passthrough: true }) response: IHeaderSetter): { token: string } {
        const refreshToken = this.tokens.issueRefresh(credentials.account);

        response.setHeader('Set-Cookie', refreshCookie(refreshToken, new Date(Date.now() + 3_600_000)));

        return { token: accessTokenOf(credentials.account, credentials.ttl) };
    }

    @SocketIOBearerPublic()
    @Get('refreshes')
    refreshes(): { count: number } {
        return { count: this.tokens.countRefreshes() };
    }
}

/** The routes of the tests, on REST and on the socket: each one gives back what it received. */
@SocketIOEnable()
@Controller('items')
class ItemsController {
    private served = 0;

    /** A page of a list: its pagination in the headers of Yii3; `served` counts the answers — a cached one repeats it. */
    @Get()
    list(@Query() query: Record<string, string>, @Res({ passthrough: true }) response: IHeaderSetter): unknown {
        this.served += 1;
        response.setHeader('X-Pagination-Total-Count', '45');
        response.setHeader('X-Pagination-Limit', query['per-page'] ?? '20');
        response.setHeader('X-Pagination-Current-Page', query.page ?? '1');
        response.setHeader('X-Pagination-Total-Pages', '3');

        return { query, served: this.served };
    }

    @Get(':id')
    get(@Param('id') id: string, @Query() query: Record<string, unknown>): unknown {
        return { id, query };
    }

    /** A creation: refused by a problem (RFC 9457) naming `#/email` when the email is `taken`, by a 401 without body when it is `silent`. */
    @Post()
    create(@Body() creation: Record<string, unknown>, @Res({ passthrough: true }) response: { status(code: number): void }): unknown {
        if (creation.email === 'silent') {
            response.status(401);
            return undefined;
        }
        if (creation.email === 'taken') {
            throw new UnprocessableEntityException({
                type: 'about:blank',
                title: 'Unprocessable Content',
                status: 422,
                detail: 'Invalid fields.',
                instance: '/api/items',
                errors: [{ pointer: '#/email', detail: 'taken' }],
            });
        }

        return { body: creation };
    }

    @Delete(':id')
    remove(@Param() params: Record<string, unknown>, @Body() body: Record<string, unknown>, @Query() query: Record<string, unknown>): unknown {
        return { params, body, query };
    }
}

/** The identity the bearer guard attached: the account and the token checked — on the socket, the token it adopted. */
@SocketIOEnable()
@Controller('me')
class MeController {
    @Get()
    me(@Req() request: { user?: IAccount }): unknown {
        return request.user;
    }
}

/** Answers that vary — their Vary set by the application, as an application does; `served` counts the answers: a
 * cached one repeats it. */
@Controller('varied')
class VariedController {
    private served = 0;

    /** The answer of an account in a language: `Vary: Authorization, Accept-Language`. */
    @Get()
    varied(@Req() request: { user?: IAccount; headers: Record<string, string | undefined> }, @Res({ passthrough: true }) response: IHeaderSetter): unknown {
        this.served += 1;
        response.setHeader('Vary', 'Authorization, Accept-Language');

        return { account: request.user?.id ?? null, language: request.headers['accept-language'] ?? null, served: this.served };
    }

    /** An answer that varies on anything: `Vary: *`. */
    @Get('star')
    star(@Res({ passthrough: true }) response: IHeaderSetter): unknown {
        this.served += 1;
        response.setHeader('Vary', '*');

        return { served: this.served };
    }
}

/** The headers a REST request arrived with (REST only: on the socket, the headers are those of the socket). */
@Controller('echo')
class EchoController {
    @Get('headers')
    headers(@Req() request: { headers: Record<string, string | undefined> }): unknown {
        return {
            authorization: request.headers.authorization ?? null,
            xRequestedWith: request.headers['x-requested-with'] ?? null,
            xRequestedFor: request.headers['x-requested-for'] ?? null,
            xCsrfToken: request.headers['x-csrf-token'] ?? null,
        };
    }

    /** The URL as the browser sent it, its query string undecoded: what a PHP application parses. */
    @Get('url')
    url(@Req() request: { originalUrl: string }): unknown {
        return { url: request.originalUrl };
    }

    /** The body as the browser sent it, before any parser: the bytes a PHP application decodes. */
    @Post('raw')
    raw(@Req() request: { rawBody?: Buffer; headers: Record<string, string | undefined> }): unknown {
        return {
            contentType: request.headers['content-type'] ?? null,
            raw: request.rawBody?.toString('utf8') ?? null,
        };
    }
}

/** The gateway of the application: admitted by the bearer of the handshake, served by the bridge. */
@WebSocketGateway({ namespace: 'test' })
class TestGateway implements OnGatewayInit, OnGatewayConnection {
    constructor(
        private readonly bridge: RestSocketBridge,
    ) {
    }

    afterInit(namespace: Namespace): void {
        namespace.use((socket: Socket, next: (error?: Error) => void) => {
            void this.bridge.admit(socket).then((admitted: boolean) => {
                if (admitted === true) {
                    next();
                } else {
                    next(new Error('Unauthorized'));
                }
            });
        });
    }

    handleConnection(socket: Socket): void {
        this.bridge.serve(socket);
    }
}

@Module({
    imports: [
        SocketIORestModule.forRoot({ prefix: '/api' }),
    ],
    controllers: [
        LoginController,
        ItemsController,
        MeController,
        EchoController,
        VariedController,
        SocketIOBearerController,
    ],
    providers: [
        Tokens,
        TestGateway,
        { provide: APP_GUARD, useClass: SocketIOBearerGuard },
    ],
})
class TestModule {
}

/** The application on a free port; the browser of the tests is on another origin: CORS with credentials, the
 * pagination headers exposed. */
function start(): Promise<void> {
    return NestFactory.create(TestModule, { logger: false, rawBody: true }).then((app) => {
        app.setGlobalPrefix('api');
        app.enableCors({
            origin: true,
            credentials: true,
            exposedHeaders: [
                'X-Pagination-Total-Count',
                'X-Pagination-Limit',
                'X-Pagination-Current-Page',
                'X-Pagination-Total-Pages',
                'Vary',
            ],
        });
        app.useWebSocketAdapter(new IoAdapter(app));

        return app.listen(0).then(() => {
            process.stdout.write(`READY ${(app.getHttpServer().address() as AddressInfo).port}\n`);
        });
    });
}

void start();
