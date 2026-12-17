/**
 * A header, whatever the case the transport gives it: HTTP lowercases them, the socket keeps the server's
 */
export function extractHeader(headers: Record<string, string>, name: string): string | undefined {
    const wanted = name.toLowerCase();
    const found = Object.entries(headers).find(([key]) => {
        return key.toLowerCase() === wanted;
    });
    return found?.[1];
}
