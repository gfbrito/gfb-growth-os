import { Router, Request, Response, NextFunction, RequestHandler } from "express";

/** Envolve um handler async para que promessas rejeitadas cheguem ao next(err). */
export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => unknown): RequestHandler {
  return (req, res, next) => {
    try {
      const out = fn(req, res, next);
      if (out && typeof (out as Promise<unknown>).catch === "function") {
        (out as Promise<unknown>).catch(next);
      }
    } catch (err) {
      next(err);
    }
  };
}

const METHODS = ["get", "post", "put", "patch", "delete", "all", "use"] as const;

/**
 * Faz com que todos os handlers registrados no router (get/post/put/patch/delete/all/use)
 * sejam envolvidos por asyncHandler. Express 4 não trata promises rejeitadas sozinho.
 */
export function wrapAsyncRouter<T extends Router>(router: T): T {
  for (const method of METHODS) {
    const original = (router as any)[method].bind(router);
    (router as any)[method] = (...args: any[]) =>
      original(
        ...args.map((arg) =>
          typeof arg === "function" && arg.length <= 3 && !(arg as any).stack ? asyncHandler(arg) : arg
        )
      );
  }
  return router;
}
