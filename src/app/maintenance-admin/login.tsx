"use client";

import { useActionState } from "react";
import { maintenanceLogin } from "./actions";

export function MaintenanceLogin() {
  const [state, action, pending] = useActionState(maintenanceLogin, {});
  return <section className="mx-auto my-12 max-w-md rounded-3xl border border-stone-300 bg-white p-8 shadow-lg">
    <h1 className="mb-3 text-2xl font-bold">Acceso de administración</h1>
    <p className="mb-6">El sitio está en mantenimiento. Ingresá con tu cuenta administradora.</p>
    <form action={action} className="grid gap-4">
      <label>Correo<input name="email" type="email" autoComplete="username" required className="mt-1 w-full rounded-xl border border-stone-400 p-3" /></label>
      <label>Contraseña<input name="password" type="password" autoComplete="current-password" required className="mt-1 w-full rounded-xl border border-stone-400 p-3" /></label>
      {state.error && <p role="alert" className="text-red-700">{state.error}</p>}
      <button disabled={pending} className="rounded-xl bg-[#a96e43] p-3 font-bold text-white disabled:opacity-50">{pending ? "Ingresando…" : "Ingresar"}</button>
    </form>
  </section>;
}
