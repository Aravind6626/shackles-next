import { Prisma, Role } from "@prisma/client";
import { ZodError } from "zod";
import { getSession } from "@/lib/session";
import { Permission, hasPermission } from "@/lib/permissions";
import { DomainError } from "@/server/services/registration-helpers.service";
import * as Sentry from "@sentry/nextjs";

export class PublicActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicActionError";
  }
}

export type ActionResponse<T> =
  | { success: true; data: T; message?: string }
  | { success: false; error: string; code?: string };

interface ActionMetadata {
  permission?: Permission;
  roles?: Role[];
}

function toSafeClientErrorMessage(error: unknown): string {
  if (error instanceof ZodError) {
    return error.issues[0]?.message || "Invalid request input.";
  }

  // Never leak Prisma or internal runtime error details to clients.
  if (
    error instanceof Prisma.PrismaClientKnownRequestError ||
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientValidationError ||
    error instanceof Prisma.PrismaClientInitializationError ||
    error instanceof Prisma.PrismaClientRustPanicError ||
    error instanceof TypeError ||
    error instanceof ReferenceError ||
    error instanceof SyntaxError ||
    error instanceof RangeError
  ) {
    return "An unexpected system error occurred. Please try again.";
  }

  if (error instanceof PublicActionError || error instanceof DomainError) {
    return error.message;
  }

  return "An unexpected system error occurred. Please try again.";
}

export async function executeSafeAction<T>(
  metadata: ActionMetadata,
  action: (session: NonNullable<Awaited<ReturnType<typeof getSession>>>) => Promise<T>
): Promise<ActionResponse<T>> {
  let session: Awaited<ReturnType<typeof getSession>> = null;
  try {
    session = await getSession();
    if (!session?.userId) {
      return { success: false, error: "Authentication required", code: "UNAUTHORIZED" };
    }

    const userRole = session.role as Role;

    if (metadata.roles && !metadata.roles.includes(userRole)) {
      return { success: false, error: "Insufficient role permissions", code: "FORBIDDEN" };
    }

    if (metadata.permission && !hasPermission(userRole, metadata.permission)) {
      return { success: false, error: `Missing required permission: ${metadata.permission}`, code: "FORBIDDEN" };
    }

    const data = await action(session);
    return { success: true, data };
  } catch (error: unknown) {
    console.error("Safe Action Error:", error);

    Sentry.captureException(error, {
      tags: {
        userId: session?.userId || "anonymous",
        userRole: session?.role || "unknown",
      },
      extra: {
        permission: metadata.permission,
        requiredRoles: metadata.roles,
      },
    });

    return {
      success: false,
      error: toSafeClientErrorMessage(error),
      code: "INTERNAL_ERROR",
    };
  }
}
