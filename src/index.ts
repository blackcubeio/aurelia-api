import { IContainer } from 'aurelia';
import { type ConfigInterface, type CsrfConfig, DEFAULT_SOCKETIO_REQUEST_TIMEOUT, IBleetConfiguration } from './configure';
import { Transport, type TransportConfig } from './enums/api';
import type { ICodec, IHttpRequest, IHttpResponse, IPagination, ITransport } from './interfaces/api';
import { IHttpService } from './services/http-service';
import { IApiService } from './services/api-service';
import { ISocketioService } from './services/socketio-service';
import { ISocketioManagerService } from './services/socketio-manager-service';
import { AjaxifyCodec } from './codecs/ajaxify-codec';
import { RequestCodec } from './codecs/request-codec';
import { CsrfCodec } from './codecs/csrf-codec';

export {
    Transport,
    AjaxifyCodec,
    RequestCodec,
    CsrfCodec,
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
    IHttpRequest,
    IHttpResponse,
    IPagination,
    CsrfConfig,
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
