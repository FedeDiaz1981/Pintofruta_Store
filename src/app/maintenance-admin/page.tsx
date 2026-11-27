import { notFound } from "next/navigation";
import AdminPage from "@/app/admin/page";
import { getCurrentViewer } from "@/infrastructure/auth/pintofruta-auth";
import { enabled } from "@/lib/maintenance";
import { MaintenanceLogin } from "./login";
import { maintenanceLogout } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default async function MaintenanceAdminPage() {
  if (!enabled(process.env.MAINTENANCE_MODE) || !enabled(process.env.MAINTENANCE_ADMIN_ENABLED)) notFound();
  const viewer = await getCurrentViewer();
  return viewer?.isAdmin ? <>
    <form action={maintenanceLogout} className="mb-4 flex justify-end">
      <button className="rounded-xl border border-stone-300 bg-white px-4 py-2">Cerrar sesión</button>
    </form>
    <AdminPage />
  </> : <MaintenanceLogin />;
}
