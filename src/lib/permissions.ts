import { Role } from "@prisma/client";

/**
 * Application permission constants.
 * Defined here rather than imported from @prisma/client because Prisma 5 omits
 * enums that are not referenced by any model field.
 */
export const Permission = {
  SCAN_ATTENDANCE: "SCAN_ATTENDANCE",
  SCAN_KIT: "SCAN_KIT",
  ONSPOT_INDIVIDUAL_REG: "ONSPOT_INDIVIDUAL_REG",
  ONSPOT_TEAM_REG: "ONSPOT_TEAM_REG",
  MANAGE_TEAMS: "MANAGE_TEAMS",
  MANAGE_SCORES: "MANAGE_SCORES",
  MANAGE_SUBMISSIONS: "MANAGE_SUBMISSIONS",
} as const;

export type Permission = (typeof Permission)[keyof typeof Permission];

/**
 * Mapping of Roles to their assigned Permissions.
 * This centralizes the authorization logic, making it easier to audit and update.
 */
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  [Role.ADMIN]: [
    Permission.SCAN_ATTENDANCE,
    Permission.SCAN_KIT,
    Permission.ONSPOT_INDIVIDUAL_REG,
    Permission.ONSPOT_TEAM_REG,
    Permission.MANAGE_TEAMS,
    Permission.MANAGE_SCORES,
    Permission.MANAGE_SUBMISSIONS,
  ],
  [Role.COORDINATOR]: [
    Permission.SCAN_ATTENDANCE,
    Permission.SCAN_KIT,
    Permission.ONSPOT_INDIVIDUAL_REG,
    Permission.ONSPOT_TEAM_REG,
    Permission.MANAGE_TEAMS,
    Permission.MANAGE_SCORES,
    Permission.MANAGE_SUBMISSIONS,
  ],
  [Role.VOLUNTEER]: [
    Permission.SCAN_ATTENDANCE,
    Permission.SCAN_KIT,
    Permission.ONSPOT_INDIVIDUAL_REG,
    Permission.ONSPOT_TEAM_REG,
  ],
  [Role.PARTICIPANT]: [],
  [Role.APPLICANT]: [],
};

/**
 * Check if a role has a specific permission.
 */
export function hasPermission(role: Role, permission: Permission): boolean {
  const permissions = ROLE_PERMISSIONS[role] || [];
  return permissions.includes(permission);
}

/**
 * Get all permissions for a given role.
 */
export function getPermissionsByRole(role: Role): Permission[] {
  return ROLE_PERMISSIONS[role] || [];
}
