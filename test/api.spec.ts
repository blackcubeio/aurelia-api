import { afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { DI, type IContainer, IPlatform, Registration } from 'aurelia';
import { BrowserPlatform } from '@aurelia/platform-browser';
import {
    AjaxifyCodec,
    ApiConfiguration,
    ApiRefusal,
    AuthReconnectCodec,
    IApiConfiguration,
    ClearCacheCodec,
    type ConfigInterface,
    IApiService,
    type ICodec,
    type IHttpRequest,
    type IHttpResponse,
    ISocketioManagerService,
    ISocketioService,
    Transport,
} from '../src/index';
import type { ITestServer } from './global-setup';

/**
 * THE API LAYER IN A BROWSER, AGAINST REAL SERVERS — NestJS (`test/server`) and Rust (`test/server-rust`) serving
 * their routes on REST and on Socket.IO, PHP (`test/server-php`) on REST: the requests an application makes, on each
 * server and each transport it offers. No mock.
 */

const SERVERS = inject('servers');

/** The origin of the server the tests talk to: set before the tests of each server. */
let SERVER = '';

/** The access token the application keeps: what its bearer codec puts on each request. */
const session = { token: '' };

/** The bearer codec of an application — the package has none: the token, and where it is kept, are the application's. */
const authCodec: ICodec = {
    encode: (ctx: IHttpRequest): Promise<IHttpRequest> => {
        return Promise.resolve({ ...ctx, headers: { ...ctx.headers, Authorization: `Bearer ${session.token}` } });
    },
};

interface IIdentity {
    id: string;
    token: string;
}

/** The containers of a test: their sockets closed after it. */
let containers: IContainer[] = [];

/** A login of an account (`account-1` by default): an access token expiring in `ttl` seconds, kept by the
 * application; the refresh cookie. */
function login(ttl: number, account: string = 'account-1'): Promise<string> {
    return fetch(`${SERVER}/api/auth/login`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account, ttl }),
    })
        .then((response) => {
            return response.json() as Promise<{ token: string }>;
        })
        .then((body) => {
            session.token = body.token;
            return body.token;
        });
}

/** The logout of the server: the refresh cookie cleared. */
function logout(): Promise<Response> {
    return fetch(`${SERVER}/api/auth/logout`, { method: 'POST', credentials: 'include' });
}

/** How many refreshes the server made. */
function refreshes(): Promise<number> {
    return fetch(`${SERVER}/api/auth/refreshes`)
        .then((response) => {
            return response.json() as Promise<{ count: number }>;
        })
        .then((body) => {
            return body.count;
        });
}

/** An application: its container, the API layer registered with this configuration. */
function containerOf(configure: (config: ConfigInterface) => void): IContainer {
    const container = DI.createContainer();

    container.register(
        Registration.instance(IPlatform, new BrowserPlatform(window)),
        ApiConfiguration.customize(configure),
    );
    containers.push(container);

    return container;
}

/** The HTTP transport of the server. */
function httpOf(config: ConfigInterface): void {
    config.transports = { type: Transport.Http, baseUrl: `${SERVER}/api` };
    config.auth = { refreshUrl: '/auth/refresh' };
}

/** The socket of the server, its token given at each handshake; HTTP after it. */
function socketOf(config: ConfigInterface): void {
    config.transports = [
        {
            type: Transport.Socketio,
            baseUrl: SERVER,
            socketOptions: {
                auth: (callback: (data: object) => void): void => {
                    callback({ token: session.token });
                },
            },
        },
        { type: Transport.Http, baseUrl: `${SERVER}/api` },
    ];
    config.auth = { refreshUrl: '/auth/refresh' };
}

/** An application on HTTP, with its bearer codec. */
function overHttp(): Promise<IApiService> {
    const container = containerOf((config) => {
        httpOf(config);
        config.codecs = [authCodec];
    });

    return Promise.resolve(container.get(IApiService));
}

/** An application on the socket, connected, with its bearer codec. */
function overSocket(): Promise<IApiService> {
    const container = containerOf((config) => {
        socketOf(config);
        config.codecs = [authCodec];
    });

    return container.get(ISocketioService).connect('/test')
        .then(() => {
            return container.get(IApiService);
        });
}

/** The transports a server offers: HTTP, and the socket when it serves its routes on it. */
function transportsOf(target: ITestServer): { transport: string; apiOf: () => Promise<IApiService> }[] {
    const transports = [{ transport: 'HTTP', apiOf: overHttp }];

    if (target.socket === true) {
        transports.push({ transport: 'Socket.io', apiOf: overSocket });
    }
    return transports;
}

afterEach(() => {
    for (const container of containers) {
        container.get(IApiService).clearCache();
        container.get(ISocketioManagerService).disconnect();
    }
    containers = [];
    sessionStorage.clear();
});

describe.each(SERVERS)('against the $name server', (target) => {
    beforeAll(() => {
        SERVER = target.origin;
    });

    describe.each(transportsOf(target))('the same request on $transport', ({ apiOf }) => {
        let api: IApiService;

        beforeEach(() => {
            return login(3600)
                .then(() => {
                    return apiOf();
                })
                .then((built) => {
                    api = built;
                });
        });

        it('fills the path parameter and carries the query', () => {
            return api.url('/items/:id', { id: 'a' }).queryString({ q: 'x' }).get()
                .then((response) => {
                    expect(response.statusCode).toBe(200);
                    expect(response.body).toEqual({ id: 'a', query: { q: 'x' } });
                });
        });

        it('sends the body of a POST', () => {
            return api.url('/items').fromJson({ name: 'n' }).post()
                .then((response) => {
                    expect(response.statusCode).toBe(201);
                    expect(response.body).toEqual({ body: { name: 'n' } });
                });
        });

        it('sends the body of a DELETE', () => {
            return api.url('/items/:id', { id: 'a' }).fromJson({ reason: 'x' }).delete()
                .then((response) => {
                    expect(response.body).toEqual({ params: { id: 'a' }, body: { reason: 'x' }, query: {} });
                });
        });

        it('asks a page and reads its pagination from the headers', () => {
            return api.url('/items').withPagination({ currentPage: 2, limit: 20 }).get<{ query: object }>()
                .then((response) => {
                    expect(response.body.query).toEqual({ 'page': '2', 'per-page': '20' });
                    expect(response.pagination).toEqual({ limit: 20, currentPage: 2, totalPages: 3, totalCount: 45 });
                });
        });

        it('rejects a refusal with its ApiRefusal, the invalid field named', () => {
            return api.url('/items').fromJson({ email: 'taken' }).post()
                .then(
                    () => {
                        expect.fail('a 422 resolved');
                    },
                    (error: unknown) => {
                        expect(error).toBeInstanceOf(ApiRefusal);
                        expect((error as ApiRefusal).statusCode).toBe(422);
                        expect((error as ApiRefusal).names('#/email')).toBe(true);
                        expect((error as ApiRefusal).says('taken')).toBe(true);
                    },
                );
        });
    });

    describe('a refusal without body, over HTTP', () => {
        beforeEach(() => {
            return login(3600);
        });

        it('rejects with its ApiRefusal, even when JSON is expected', () => {
            return overHttp()
                .then((api) => {
                    return api.url('/items').fromJson({ email: 'silent' }).toJson().post();
                })
                .then(
                    () => {
                        expect.fail('a 401 resolved');
                    },
                    (error: unknown) => {
                        expect(error).toBeInstanceOf(ApiRefusal);
                        expect((error as ApiRefusal).statusCode).toBe(401);
                    },
                );
        });
    });

    describe('the codecs on an HTTP request', () => {
        beforeEach(() => {
            const meta = document.createElement('meta');

            meta.name = 'csrf';
            meta.content = 'csrf-token';
            document.head.append(meta);

            return login(3600);
        });

        afterEach(() => {
            document.head.querySelector('meta[name="csrf"]')?.remove();
        });

        it('puts X-Requested-With, the CSRF token, the bearer of the application and a codec of the request', () => {
            return overHttp()
                .then((api) => {
                    return api.url('/echo/headers').withInputCodec(AjaxifyCodec.codec).get();
                })
                .then((response) => {
                    expect(response.body).toEqual({
                        authorization: `Bearer ${session.token}`,
                        xRequestedWith: 'XMLHttpRequest',
                        xRequestedFor: 'Ajaxify',
                        xCsrfToken: 'csrf-token',
                    });
                });
        });
    });

    /**
     * A QUERY STRING for a PHP application, in the form of the form body: `ids[]=1`, `filter[status]=open`, a value as the
     * application gave it (`true` stays `true`), null left out. The socket gets the fields a server reads from it — text, lists, objects —, as REST gives them.
     */
    describe('a query string, for PHP', () => {
        const query = { ids: [1, 2], active: true, none: null };

        beforeEach(() => {
            return login(3600);
        });

        it('writes the query and the data of a GET in the URL, in PHP form', () => {
            return overHttp()
                .then((api) => {
                    return api.url('/echo/url').queryString(query).fromJson({ filter: { status: 'open' } }).get<{ url: string }>();
                })
                .then((response) => {
                    expect(response.body.url).toBe('/api/echo/url?ids%5B%5D=1&ids%5B%5D=2&active=true&filter%5Bstatus%5D=open');
                });
        });

        // The lists and the objects are the form of PHP, which has no socket: NestJS and Rust read scalars.
        it.runIf(target.socket)('carries on the socket the fields a server reads from that query, as text', () => {
            return overSocket()
                .then((api) => {
                    return api.url('/items/:id', { id: 'a' }).queryString({ size: 2, active: true, none: null }).get();
                })
                .then((response) => {
                    expect(response.body).toEqual({ id: 'a', query: { size: '2', active: 'true' } });
                });
        });

        it('keeps two queries of one URL apart in the cache', () => {
            return overHttp()
                .then((api) => {
                    return api.url('/items/:id', { id: 'a' }).queryString({ q: 'x' }).withCache({ ttl: 60 }).get()
                        .then(() => {
                            return api.url('/items/:id', { id: 'a' }).queryString({ q: 'y' }).withCache({ ttl: 60 }).get();
                        });
                })
                .then((response) => {
                    expect(response.body).toEqual({ id: 'a', query: { q: 'y' } });
                });
        });
    });

    /**
     * A FORM BODY (fromForm) for a PHP application, in the form PHP applications use: `tags[]=a` for a list of values, the
     * indexes kept for a list of objects or of lists (with `[]`, PHP would open a new element at each field). The
     * references were captured with PHP 8.2: `parse_str()` of the expected body.
     */
    describe('a form body (fromForm), for PHP', () => {
        const form = {
            name: 'Jean Dupont',
            size: 2,
            price: 9.5,
            active: true,
            archived: false,
            note: null,
            tags: ['a', 'b'],
            matrix: [[1, 2], [3]],
            empty: [],
            address: { city: 'Lyon', zip: '69001' },
            lines: [{ sku: 'x', qty: 1 }, { sku: 'y', qty: 2 }],
            label: 'é & = ? +',
        };

        beforeEach(() => {
            return login(3600);
        });

        it('sends tags[]= for a list of values, the indexes for a list of objects or lists', () => {
            return overHttp()
                .then((api) => {
                    return api.url('/echo/raw').fromForm(form).post<{ contentType: string; raw: string }>();
                })
                .then((response) => {
                    expect(response.body.contentType).toBe('application/x-www-form-urlencoded');
                    expect(response.body.raw).toBe(
                        'name=Jean+Dupont&size=2&price=9.5&active=true&archived=false&tags%5B%5D=a&tags%5B%5D=b'
                        + '&matrix%5B0%5D%5B%5D=1&matrix%5B0%5D%5B%5D=2&matrix%5B1%5D%5B%5D=3'
                        + '&address%5Bcity%5D=Lyon&address%5Bzip%5D=69001&lines%5B0%5D%5Bsku%5D=x&lines%5B0%5D%5Bqty%5D=1'
                        + '&lines%5B1%5D%5Bsku%5D=y&lines%5B1%5D%5Bqty%5D=2&label=%C3%A9+%26+%3D+%3F+%2B',
                    );
                });
        });

        it.runIf(target.name === 'php')('is read back by PHP ($_POST) as parse_str() reads it', () => {
            return overHttp()
                .then((api) => {
                    return api.url('/items').fromForm(form).post();
                })
                .then((response) => {
                    expect(response.body).toEqual({
                        body: {
                            name: 'Jean Dupont',
                            size: '2',
                            price: '9.5',
                            active: 'true',
                            archived: 'false',
                            tags: ['a', 'b'],
                            matrix: [['1', '2'], ['3']],
                            address: { city: 'Lyon', zip: '69001' },
                            lines: [{ sku: 'x', qty: '1' }, { sku: 'y', qty: '2' }],
                            label: 'é & = ? +',
                        },
                    });
                });
        });
    });

    describe('the cache', () => {
        let api: IApiService;

        beforeEach(() => {
            return login(3600)
                .then(() => {
                    return overHttp();
                })
                .then((built) => {
                    api = built;
                });
        });

        it('answers the same request again from the cache', () => {
            let first: IHttpResponse<{ served: number }>;

            return api.url('/items').queryString({ page: 1 }).withCache({ ttl: 60 }).get<{ served: number }>()
                .then((response) => {
                    first = response;
                    return api.url('/items').queryString({ page: 1 }).withCache({ ttl: 60 }).get<{ served: number }>();
                })
                .then((response) => {
                    expect(response.body.served).toBe(first.body.served);
                    // The Vary the server answered (its CORS adds one: `Origin` for NestJS, three names for tower-http,
                    // none for PHP) is kept beside the answer, its names lowercased and sorted.
                    const varyNames = (first.headers.vary ?? '')
                        .split(',')
                        .map((name) => name.trim().toLowerCase())
                        .filter((name) => name !== '')
                        .sort();
                    const keys = Object.keys(sessionStorage).sort();
                    const cacheKey = expect.stringMatching(/^api-cache:[0-9a-f]{64}$/);
                    const varyKey = expect.stringMatching(/^api-cache-vary:[0-9a-f]{64}$/);
                    expect(keys).toEqual(varyNames.length > 0 ? [varyKey, cacheKey] : [cacheKey]);
                    if (varyNames.length > 0) {
                        expect(JSON.parse(sessionStorage.getItem(keys[0]) ?? '{}').names).toEqual(varyNames);
                    }
                });
        });

        it('keeps two pages of a list apart, whatever the length of their URL', () => {
            return api.url('/items').queryString({ category: 'books', page: 1 }).withCache({ ttl: 60 }).get()
                .then(() => {
                    return api.url('/items').queryString({ category: 'books', page: 2 }).withCache({ ttl: 60 }).get<{ query: object }>();
                })
                .then((response) => {
                    expect(response.body.query).toEqual({ category: 'books', page: '2' });
                });
        });

        it('caches a request whose data is not Latin-1', () => {
            return api.url('/items').fromJson({ q: 'prix en €' }).withCache({ ttl: 60 }).get<{ query: object }>()
                .then((response) => {
                    expect(response.body.query).toEqual({ q: 'prix en €' });
                });
        });
    });

    describe('clearing the cache', () => {
        let api: IApiService;

        /** A list cached in this storage: its `served` tells a cached answer (repeated) from a new one. */
        function cached(storage: 'session' | 'memory'): Promise<number> {
            return api.url('/items').queryString({ storage }).withCache({ ttl: 60, storage }).get<{ served: number }>()
                .then((response) => {
                    return response.body.served;
                });
        }

        /** Both lists cached: their `served`. */
        function cacheBoth(): Promise<number[]> {
            return cached('session')
                .then((session) => {
                    return cached('memory').then((memory) => {
                        return [session, memory];
                    });
                });
        }

        beforeEach(() => {
            return login(3600)
                .then(() => {
                    return overHttp();
                })
                .then((built) => {
                    api = built;
                });
        });

        it('empties the cache of both storages, nothing else of sessionStorage', () => {
            let before: number[];

            sessionStorage.setItem('application', 'kept');

            return cacheBoth()
                .then((served) => {
                    before = served;
                    api.clearCache();
                    expect(Object.keys(sessionStorage)).toEqual(['application']);
                    return cacheBoth();
                })
                .then((served) => {
                    expect(served[0]).not.toBe(before[0]);
                    expect(served[1]).not.toBe(before[1]);
                });
        });

        it('empties it by ClearCacheCodec on the logout of the application', () => {
            let before: number[];

            return cacheBoth()
                .then((served) => {
                    before = served;
                    return api.url('/auth/logout').withOutputCodec(ClearCacheCodec.codec).post();
                })
                .then(() => {
                    return cacheBoth();
                })
                .then((served) => {
                    expect(served[0]).not.toBe(before[0]);
                    expect(served[1]).not.toBe(before[1]);
                });
        });

        it('empties it by ClearCacheCodec even when the request is refused', () => {
            let before: number[];

            return cacheBoth()
                .then((served) => {
                    before = served;
                    return api.url('/items').fromJson({ email: 'taken' }).withOutputCodec(ClearCacheCodec.codec).post()
                        .catch((error: unknown) => {
                            expect(error).toBeInstanceOf(ApiRefusal);
                        });
                })
                .then(() => {
                    return cacheBoth();
                })
                .then((served) => {
                    expect(served[0]).not.toBe(before[0]);
                    expect(served[1]).not.toBe(before[1]);
                });
        });
    });

    describe('the cache of an answer that varies (its Vary, set by the application)', () => {
        let api: IApiService;

        interface IVaried {
            account: string;
            language: string | null;
            served: number;
        }

        /** A codec of the request putting its language. */
        function language(value: string): ICodec {
            return {
                encode: (ctx: IHttpRequest): Promise<IHttpRequest> => {
                    return Promise.resolve({ ...ctx, headers: { ...ctx.headers, 'Accept-Language': value } });
                },
            };
        }

        function varied(value: string): Promise<IHttpResponse<IVaried>> {
            return api.url('/varied').withInputCodec(language(value)).withCache({ ttl: 60 }).get<IVaried>();
        }

        beforeEach(() => {
            return overHttp()
                .then((built) => {
                    api = built;
                });
        });

        it('keeps the answer of each account apart, each one cached', () => {
            let first: IVaried;
            let firstToken = '';

            return login(3600, 'account-1')
                .then((token) => {
                    firstToken = token;
                    return varied('fr');
                })
                .then((response) => {
                    first = response.body;
                    expect(Object.keys(sessionStorage).some((key) => key.startsWith('api-cache-vary:'))).toBe(true);
                    return login(3600, 'account-2');
                })
                .then(() => {
                    return varied('fr');
                })
                .then((response) => {
                    expect(response.body.account).toBe('account-2');
                    session.token = firstToken;
                    return varied('fr');
                })
                .then((response) => {
                    expect(response.body).toEqual(first);
                });
        });

        it('keeps two languages apart, both cached at once', () => {
            let french: IVaried;
            let english: IVaried;

            return login(3600)
                .then(() => {
                    return varied('fr');
                })
                .then((response) => {
                    french = response.body;
                    return varied('en');
                })
                .then((response) => {
                    english = response.body;
                    expect(english.language).toBe('en');
                    expect(english.served).not.toBe(french.served);
                    return Promise.all([varied('fr'), varied('en')]);
                })
                .then(([againFrench, againEnglish]) => {
                    expect(againFrench.body).toEqual(french);
                    expect(againEnglish.body).toEqual(english);
                });
        });

        it('never caches an answer that varies on anything (Vary: *)', () => {
            let first: number;

            return login(3600)
                .then(() => {
                    return api.url('/varied/star').withCache({ ttl: 60 }).get<{ served: number }>();
                })
                .then((response) => {
                    first = response.body.served;
                    return api.url('/varied/star').withCache({ ttl: 60 }).get<{ served: number }>();
                })
                .then((response) => {
                    expect(response.body.served).not.toBe(first);
                });
        });

        it('takes the headers its Vary names in any order', () => {
            let first: IVaried;

            return login(3600)
                .then(() => {
                    return varied('fr');
                })
                .then((response) => {
                    first = response.body;
                    const varyKey = Object.keys(sessionStorage).find((key) => key.startsWith('api-cache-vary:')) ?? '';
                    // The same Vary names (those of the application, and those its CORS adds), in another order.
                    const names = JSON.parse(sessionStorage.getItem(varyKey) ?? '{}').names as string[];
                    sessionStorage.setItem(varyKey, JSON.stringify({ names: [...names].reverse(), expires: null }));
                    return varied('fr');
                })
                .then((response) => {
                    expect(response.body).toEqual(first);
                });
        });

        it('keeps the text and the JSON of one URL apart', () => {
            return login(3600)
                .then(() => {
                    return api.url('/items/:id', { id: 'a' }).toText().withCache({ ttl: 60 }).get<string>();
                })
                .then((response) => {
                    expect(typeof response.body).toBe('string');
                    return api.url('/items/:id', { id: 'a' }).toJson().withCache({ ttl: 60 }).get<object>();
                })
                .then((response) => {
                    expect(response.body).toEqual({ id: 'a', query: {} });
                });
        });
    });

    describe('AuthReconnectCodec', () => {
        /** An application whose access token is refreshed before it expires: its refresh keeps the fresh token. */
        function reconnecting(transports: (config: ConfigInterface) => void, onLogout: () => void = () => undefined): IContainer {
            const container = containerOf((config) => {
                transports(config);
                config.codecs = [
                    authCodec,
                    {
                        type: AuthReconnectCodec,
                        config: {
                            refresh: (): Promise<string> => {
                                return container.get(IApiService).refreshToken()
                                    .then((fresh) => {
                                        session.token = fresh;
                                        return fresh;
                                    });
                            },
                            logout: onLogout,
                        },
                    },
                ];
            });

            return container;
        }

        it('refreshes an access token about to expire before an HTTP request, which carries the fresh one', () => {
            let expiring = '';
            let before = 0;

            return login(30)
                .then((token) => {
                    expiring = token;
                    return refreshes();
                })
                .then((count) => {
                    before = count;
                    return reconnecting(httpOf).get(IApiService).url('/me').get<IIdentity>();
                })
                .then((response) => {
                    expect(response.body.id).toBe('account-1');
                    expect(response.body.token).not.toBe(expiring);
                    expect(response.body.token).toBe(session.token);
                    return refreshes();
                })
                .then((count) => {
                    expect(count).toBe(before + 1);
                });
        });

        it.runIf(target.socket)('refreshes it before a socket request and the socket adopts the fresh one, without reconnecting', () => {
            let expiring = '';
            let container: IContainer;

            return login(30)
                .then((token) => {
                    expiring = token;
                    container = reconnecting(socketOf);
                    return container.get(ISocketioService).connect('/test');
                })
                .then(() => {
                    return container.get(IApiService).url('/me').get<IIdentity>();
                })
                .then((response) => {
                    expect(response.body.token).not.toBe(expiring);
                    expect(response.body.token).toBe(session.token);
                    expect(container.get(ISocketioService).isConnected()).toBe(true);
                });
        });

        it('calls logout and rejects the request when the refresh fails', () => {
            let loggedOut = false;

            return login(30)
                .then(() => {
                    return logout();
                })
                .then(() => {
                    return reconnecting(httpOf, () => {
                        loggedOut = true;
                    }).get(IApiService).url('/me').get();
                })
                .then(
                    () => {
                        expect.fail('the request resolved without a session');
                    },
                    (error: unknown) => {
                        expect(error).toBeInstanceOf(ApiRefusal);
                        expect((error as ApiRefusal).statusCode).toBe(401);
                        expect(loggedOut).toBe(true);
                    },
                );
        });
    });

    describe.runIf(target.socket)('the transports', () => {
        it('takes HTTP when the socket was not connected', () => {
            return login(3600)
                .then(() => {
                    const container = containerOf((config) => {
                        socketOf(config);
                        config.codecs = [authCodec];
                    });

                    return container.get(IApiService).url('/items/:id', { id: 'a' }).get();
                })
                .then((response) => {
                    expect(response.body).toEqual({ id: 'a', query: {} });
                });
        });
    });
});

describe('IApiConfiguration', () => {
    it('is the configuration ApiConfiguration registers: what customize() sets is read there', () => {
        const container = containerOf((config) => {
            config.fallback = 250;
        });

        expect(container.get(IApiConfiguration).getConfig().fallback).toBe(250);
    });
});

describe('a request that cannot be built', () => {
    it('rejects a path parameter found nowhere, without throwing', () => {
        const api = containerOf(httpOf).get(IApiService);
        let request: Promise<unknown> = Promise.resolve();
        let thrown: unknown = null;

        // Called as an application calls it — not inside a then(), which would turn a throw into a rejection.
        try {
            request = api.url('/items/:id').get();
        } catch (error: unknown) {
            thrown = error;
        }
        expect(thrown).toBeNull();

        return request
            .then(
                () => {
                    expect.fail('a request without its path parameter resolved');
                },
                (error: unknown) => {
                    expect(error).toBeInstanceOf(Error);
                    expect((error as Error).message).toBe('Missing path param \':id\'');
                },
            );
    });
});
