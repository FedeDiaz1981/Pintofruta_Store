# Mantenimiento

Variables del servidor (reiniciar localmente o hacer redeploy en Hostinger):

```env
MAINTENANCE_MODE=true
MAINTENANCE_ADMIN_ENABLED=true
MAINTENANCE_ADMIN_PATH=/gestion-pf-8d72c19a
```

- `MAINTENANCE_MODE=false`: funcionamiento habitual.
- `MAINTENANCE_MODE=true` y `MAINTENANCE_ADMIN_ENABLED=false` (o ausente): mantenimiento total, también bloquea administrador y APIs.
- Ambas en `true`: público en mantenimiento y administrador disponible en `https://pintofruta.com/gestion-pf-8d72c19a` (o la ruta configurada).

La ruta debe ser un único segmento que empiece con `/`, con letras, números, guiones o guiones bajos. No usar `/admin`, `/api`, `/auth` ni `/maintenance-admin`. Una ruta inválida usa el valor predeterminado del ejemplo.

El acceso privado exige iniciar sesión con una cuenta administradora activa. `/admin` y `/maintenance-admin` permanecen bloqueados como entradas públicas. Las APIs administrativas requieren sesión administradora firmada y mantienen sus verificaciones habituales. El sincronizador Excel también queda bloqueado durante mantenimiento; esta opción habilita únicamente el panel y sus operaciones autenticadas.

Elegí una ruta propia poco predecible. La ruta no reemplaza las credenciales. No usa variables `NEXT_PUBLIC_`.
