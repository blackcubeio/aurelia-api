export enum Transport {
    Socketio = 'socketio',
    Http = 'http',
}

export interface TransportWithConfig {
    type: Transport;
    baseUrl?: string;
    /**
     * Socketio seulement : combien de temps (ms) une requête attend l'ack du serveur avant d'être rejetée — et
     * l'`ApiService` passe alors au transport suivant, qui REJOUE la requête. À régler au-dessus de la plus longue
     * requête que l'application fait passer par le socket (une question à un LLM, un dépôt de fichier) : une
     * requête plus longue que ce délai part deux fois. Défaut : `DEFAULT_SOCKETIO_REQUEST_TIMEOUT` (5 000 ms).
     */
    requestTimeout?: number;
    /**
     * Socketio only: socket.io-client options of a connection opened without options of its own (by a request,
     * `on()` or `emit()`), e.g. `auth: (cb) => cb({ token })`, called at each handshake so the token is fresh.
     */
    socketOptions?: Record<string, any>;
}

export type TransportEntry = Transport | TransportWithConfig;
export type TransportConfig = TransportEntry | TransportEntry[];