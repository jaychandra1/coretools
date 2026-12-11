import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Mailer } from "./email.js";
import { clientIp } from "./http.js";

/** What every handler gets: the dependencies plus this request. */
export interface Deps {
  db: Db;
  config: Config;
  mailer: Mailer;
  /** Work that may finish after the response (Worker ctx.waitUntil). */
  waitUntil?: (promise: Promise<unknown>) => void;
}

export interface Ctx extends Deps {
  request: Request;
  url: URL;
  ip: string;
}

export function makeCtx(request: Request, deps: Deps): Ctx {
  return { ...deps, request, url: new URL(request.url), ip: clientIp(request) };
}
