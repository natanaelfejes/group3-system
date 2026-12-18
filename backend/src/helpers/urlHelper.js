import * as url from "node:url";

export function urlNoPath(req) {
    return url.format({
        protocol: req.protocol,
        host: req.get('host'),
    });
}
