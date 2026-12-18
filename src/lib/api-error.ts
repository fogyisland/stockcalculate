import { NextRequest, NextResponse } from "next/server";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message = "unauthorized") {
    super(401, "unauthorized", message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends ApiError {
  constructor(message = "forbidden") {
    super(403, "forbidden", message);
    this.name = "ForbiddenError";
  }
}

export class BadRequestError extends ApiError {
  constructor(message = "bad request") {
    super(400, "bad_request", message);
    this.name = "BadRequestError";
  }
}

export class NotFoundError extends ApiError {
  constructor(message = "not found") {
    super(404, "not_found", message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends ApiError {
  constructor(message = "conflict") {
    super(409, "conflict", message);
    this.name = "ConflictError";
  }
}

type RouteContext<P = unknown> = { params: Promise<P> };
type Handler<P = unknown> = (
  req: NextRequest,
  ctx: RouteContext<P>,
) => Promise<NextResponse>;

export function apiHandler<P = unknown>(h: Handler<P>): Handler<P> {
  return async (req, ctx) => {
    try {
      return await h(req, ctx);
    } catch (e) {
      if (e instanceof ApiError) {
        return NextResponse.json(
          { error: e.message, code: e.code },
          { status: e.status },
        );
      }
      console.error("[api]", e);
      return NextResponse.json(
        { error: "internal", code: "internal" },
        { status: 500 },
      );
    }
  };
}

/**
 * Minimal guard for routes that keep their own try/catch and error bodies.
 * It ONLY translates an escaping `ApiError` (e.g. the UnauthorizedError /
 * ForbiddenError thrown by `requirePermission` before a route's own try block)
 * into its proper HTTP status. Every other error is re-thrown unchanged, so
 * existing success responses and non-auth error handling are preserved exactly.
 */
export function withApiErrorMapping<P = unknown>(h: Handler<P>): Handler<P> {
  return async (req, ctx) => {
    try {
      return await h(req, ctx);
    } catch (e) {
      if (e instanceof ApiError) {
        return NextResponse.json(
          { error: e.message, code: e.code },
          { status: e.status },
        );
      }
      throw e;
    }
  };
}
