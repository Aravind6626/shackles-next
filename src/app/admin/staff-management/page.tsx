import { requireAdmin } from "@/lib/session";
import StaffManagementClient from "./StaffManagementClient";

export default async function StaffManagementPage() {
  // Staff management is restricted to SuperAdmins. The client component's
  // server actions also enforce ADMIN access, but this page-level guard keeps
  // the management UI from rendering for any other role.
  await requireAdmin();
  return <StaffManagementClient />;
}
