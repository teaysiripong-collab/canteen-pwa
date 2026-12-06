/**
 * Every error surfaced to a user goes through AppError so the UI can show a Thai
 * message and never a raw database error.
 */
export type AppErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "CONFLICT"
  | "INSUFFICIENT_STOCK"
  | "RATE_LIMITED"
  | "INTERNAL";

const DEFAULT_MESSAGES_TH: Record<AppErrorCode, string> = {
  UNAUTHENTICATED: "กรุณาเข้าสู่ระบบก่อนใช้งาน",
  FORBIDDEN: "คุณไม่มีสิทธิ์ทำรายการนี้",
  NOT_FOUND: "ไม่พบข้อมูลที่ต้องการ",
  VALIDATION: "ข้อมูลไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง",
  CONFLICT: "ข้อมูลนี้ถูกใช้งานอยู่แล้ว",
  INSUFFICIENT_STOCK: "สต๊อกคงเหลือไม่เพียงพอ",
  RATE_LIMITED: "ทำรายการบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
  INTERNAL: "ไม่สามารถบันทึกรายการได้ กรุณาลองใหม่",
};

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly fieldErrors?: Record<string, string[]>;

  constructor(
    code: AppErrorCode,
    message?: string,
    options?: { fieldErrors?: Record<string, string[]>; cause?: unknown },
  ) {
    super(message ?? DEFAULT_MESSAGES_TH[code], { cause: options?.cause });
    this.name = "AppError";
    this.code = code;
    this.fieldErrors = options?.fieldErrors;
  }
}

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; code: AppErrorCode; message: string; fieldErrors?: Record<string, string[]> };

export function actionSuccess(): ActionResult;
export function actionSuccess<T>(data: T): ActionResult<T>;
export function actionSuccess<T>(data?: T): ActionResult<T | undefined> {
  return { ok: true, data };
}

/**
 * Converts anything thrown inside a server action into a safe payload for the client.
 * Unknown errors are logged server-side and replaced with a generic Thai message.
 */
export function toActionError(error: unknown): Extract<ActionResult, { ok: false }> {
  if (error instanceof AppError) {
    return {
      ok: false,
      code: error.code,
      message: error.message,
      fieldErrors: error.fieldErrors,
    };
  }

  console.error("[unhandled action error]", error);
  return {
    ok: false,
    code: "INTERNAL",
    message: DEFAULT_MESSAGES_TH.INTERNAL,
  };
}

const HTTP_STATUS: Record<AppErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 400,
  CONFLICT: 409,
  INSUFFICIENT_STOCK: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

/**
 * The HTTP status a route handler should answer with.
 *
 * Kept beside the codes so a new error code cannot quietly default to 500 — "the server is
 * broken" and "you may not do that" are different facts, and monitoring reads the difference.
 */
export function httpStatusFor(error: unknown): number {
  return error instanceof AppError ? HTTP_STATUS[error.code] : 500;
}

/**
 * The Postgres error behind a failed query. Drizzle (>= 0.44) wraps driver errors in its own
 * `DrizzleQueryError` and keeps the original as `cause`, so the SQLSTATE and constraint name
 * are one or more levels down. Walking the chain keeps every caller working whichever way
 * the error arrives.
 */
export function postgresErrorOf(
  error: unknown,
): { code?: string; constraint_name?: string } | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth += 1) {
    if ("code" in current && typeof (current as { code?: unknown }).code === "string") {
      const code = (current as { code: string }).code;
      // SQLSTATE codes are five characters; AppError codes are words and are skipped.
      if (/^[0-9A-Z]{5}$/.test(code)) return current as { code: string; constraint_name?: string };
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

/** Maps Postgres unique-violation errors onto a Thai message instead of leaking SQL. */
export function isUniqueViolation(error: unknown): boolean {
  return postgresErrorOf(error)?.code === "23505";
}
