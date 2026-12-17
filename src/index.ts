import { IContainer } from 'aurelia';
import { type AuthConfig, type ConfigInterface, type CsrfConfig, DEFAULT_SOCKETIO_REQUEST_TIMEOUT, IBleetConfiguration } from './configure';
import { type SocketioOptions, Transport, type TransportConfig } from './enums/api';
import type { CodecEntry, CodecWithConfig, ICodec, IHttpRequest, IHttpResponse, IPagination, IPathParams, IProblem, IProblemError, IQueryParams, IQueryValue, ITransport } from './interfaces/api';
import { HttpStatus, ResponseHeader } from './enums/http';
import { PaginationDefault, PaginationHeader, PaginationParam } from './enums/pagination';
import type { IPaginationConfig, IPaginationParams } from './interfaces/api';
import { ApiRefusal } from './errors/api-refusal';
import { IHttpService } from './services/http-service';
import { IApiService } from './services/api-service';
import { ISocketioService } from './services/socketio-service';
import { ISocketioManagerService } from './services/socketio-manager-service';
import { AjaxifyCodec } from './codecs/ajaxify-codec';
import { RequestCodec } from './codecs/request-codec';
import { CsrfCodec } from './codecs/csrf-codec';
import { ClearCacheCodec } from './codecs/clear-cache-codec';
import { AuthReconnectCodec, type IAuthReconnectConfig } from './codecs/auth-reconnect-codec';

export {
    ApiRefusal,
    HttpStatus,
    ResponseHeader,
    PaginationDefault,
    PaginationHeader,
    PaginationParam,
    Transport,
    AjaxifyCodec,
    RequestCodec,
    CsrfCodec,
    ClearCacheCodec,
    AuthReconnectCodec,
    DEFAULT_SOCKETIO_REQUEST_TIMEOUT,
    IBleetConfiguration,
    IHttpService,
    IApiService,
    ISocketioService,
    ISocketioManagerService
};

/** The interfaces and the types: named apart, as a bundler transpiling file by file cannot tell them from the values. */
export type {
    TransportConfig,
    ITransport,
    ICodec,
    CodecEntry,
    CodecWithConfig,
    IHttpRequest,
    IHttpResponse,
    IPagination,
    IPaginationConfig,
    IPaginationParams,
    IPathParams,
    IQueryParams,
    IQueryValue,
    IProblem,
    IProblemError,
    SocketioOptions,
    CsrfConfig,
    AuthConfig,
    IAuthReconnectConfig,
    ConfigInterface
};

function createApiConfiguration(optionsCallback?: (options: ConfigInterface) => void) {
    return {
        register(container: IContainer) {
            const configClass = container.get(IBleetConfiguration);
            configClass.setContainer(container);

            if (optionsCallback) {
                const options = configClass.getConfig();
                optionsCallback(options);
            }

            configClass.registerTransportInterface(Transport.Http, IHttpService);
            configClass.registerTransportInterface(Transport.Socketio, ISocketioService);
            configClass.registerGlobalCodec(RequestCodec.codec);

            return container;
        },
        customize(callback: (options: ConfigInterface) => void) {
            return createApiConfiguration(callback);
        }
    };
}

export const ApiConfiguration = createApiConfiguration();
