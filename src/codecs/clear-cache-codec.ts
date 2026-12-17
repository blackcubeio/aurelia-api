import {ICodec, IHttpResponse} from '../interfaces/api';
import {ApiService} from '../services/api-service';

/**
 * Empties the cache of the API layer when the answer of its request arrives — success or refusal: put on the logout of
 * the application (`withOutputCodec(ClearCacheCodec.codec)`), no answer of the session survives it, whoever logs in next.
 */
export class ClearCacheCodec {

    public static codec: ICodec = {
        decode: (response: IHttpResponse) => {
            ApiService.clearCache();
            return Promise.resolve(response);
        }
    };
}
