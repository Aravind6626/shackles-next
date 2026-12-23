-- Drop unused RolePermission table (RBAC now uses src/lib/permissions.ts as single source of truth).
DROP TABLE IF EXISTS "RolePermission";
