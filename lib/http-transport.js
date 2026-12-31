import { Readable } from "node:stream";

// The shared Connection carrier authenticates the owner and checks the request
// source before dispatch. A raw HTTP caller cannot supply this capability.
export const HOST_FETCH_ADMITTED = Symbol(
  "dshapi: owner admitted by Connection",
);

export function registerPanelRoutes(routes, connection, webServer) {
  const fetchRegistry = connection?.fetch;
  const disposers = [];
  const dispose = async () => {
    await Promise.all(
      disposers
        .splice(0)
        .reverse()
        .map(async (fn) => fn?.()),
    );
  };
  try {
    for (const route of routes) {
      if (typeof fetchRegistry?.register === "function") {
        disposers.push(
          fetchRegistry.register({
            path: route.path,
            methods: [route.method],
            requestBody: "streaming",
            async fetch(request) {
              request.signal.throwIfAborted();
              const incoming = Object.assign(
                request.body
                  ? Readable.fromWeb(request.body)
                  : Readable.from([]),
                {
                  headers: Object.fromEntries(request.headers),
                  method: request.method,
                  url: route.path,
                  signal: request.signal,
                },
              );
              const headers = new Headers();
              let body;
              const outgoing = {
                statusCode: 200,
                setHeader: (name, value) => headers.set(name, value),
                end: (value) => {
                  body = value;
                },
              };
              try {
                await route.handler(incoming, outgoing, HOST_FETCH_ADMITTED);
                return new Response(body, {
                  status: outgoing.statusCode,
                  headers,
                });
              } finally {
                incoming.destroy();
              }
            },
          }),
        );
      } else {
        disposers.push(
          webServer.register({
            kind: route.kind,
            path: route.path,
            auth: "required",
            handler(req, res, peer) {
              if (peer && peer.principal?.kind !== "owner") {
                res.statusCode = 403;
                res.setHeader("Cache-Control", "no-store");
                res.end("forbidden");
                return;
              }
              return route.handler(req, res);
            },
          }),
        );
      }
    }
    return dispose;
  } catch (error) {
    void dispose().catch(() => {});
    throw error;
  }
}
