"use server";

import { redirect } from "next/navigation";
import { signInWithCredentials, signOutViewerSession } from "@/infrastructure/auth/pintofruta-auth";
import { enabled, maintenanceAdminPath } from "@/lib/maintenance";

export async function maintenanceLogin(_: { error?: string }, data: FormData): Promise<{ error?: string }> {
  if (!enabled(process.env.MAINTENANCE_MODE) || !enabled(process.env.MAINTENANCE_ADMIN_ENABLED)) {
    return { error: "El acceso está deshabilitado." };
  }
  const result = await signInWithCredentials(String(data.get("email") || ""), String(data.get("password") || ""));
  if (!result.ok) return { error: result.error };
  if (!result.viewer.isAdmin) {
    await signOutViewerSession();
    return { error: "Este acceso requiere una cuenta administradora." };
  }
  redirect(maintenanceAdminPath());
}

export async function maintenanceLogout() {
  await signOutViewerSession();
  redirect(maintenanceAdminPath());
}
