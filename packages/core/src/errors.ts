export interface LauncherErrorOptions {
  code: string;
  suggestion?: string;
  cause?: unknown;
  details?: Record<string, unknown>;
}

/**
 * 统一的人类可读错误：message 面向用户说明发生了什么，suggestion 给出下一步建议。
 */
export class LauncherError extends Error {
  readonly code: string;
  readonly suggestion?: string;
  readonly details?: Record<string, unknown>;

  constructor(message: string, options: LauncherErrorOptions) {
    super(message);
    this.name = 'LauncherError';
    this.code = options.code;
    this.suggestion = options.suggestion;
    this.details = options.details;
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export interface UserFacingError {
  code: string;
  title: string;
  message: string;
  suggestion?: string;
}

export function isLauncherError(error: unknown): error is LauncherError {
  return error instanceof LauncherError;
}

export function toUserFacingError(error: unknown): UserFacingError {
  if (error instanceof LauncherError) {
    return {
      code: error.code,
      title: error.code,
      message: error.message,
      suggestion: error.suggestion,
    };
  }
  if (error instanceof Error) {
    return {
      code: 'UNEXPECTED_ERROR',
      title: 'UNEXPECTED_ERROR',
      message: error.message || error.name,
    };
  }
  return {
    code: 'UNEXPECTED_ERROR',
    title: 'UNEXPECTED_ERROR',
    message: String(error),
  };
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
