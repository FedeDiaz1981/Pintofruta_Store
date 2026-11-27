# Respaldo persistente de imágenes

Configurar en Hostinger, usando las rutas reales del servidor:

```env
STORAGE_PROVIDER=hostinger
HOSTINGER_UPLOAD_DIR=/home/ACCOUNT/domains/pintofruta.com/public_html/uploads
HOSTINGER_UPLOAD_BACKUP_DIR=/home/ACCOUNT/domains/pintofruta.com/uploads-backup
```

`ACCOUNT` es un ejemplo: reemplazarlo por la cuenta real. La carpeta de respaldo debe estar fuera de `public_html`, del proyecto y de cualquier directorio que Hostinger reemplace al desplegar. El proceso Node debe poder leerla y escribirla. No configurar variables FTP en producción para este flujo: la restauración usa el disco del servidor.

Cada carga realizada por la aplicación escribe primero una copia completa en el respaldo; si falla, la carga informa error. Conserva subcarpetas y nombres (`products`, `brands`, `hero_slides`, etc.). Las URLs públicas siguen siendo `/uploads/...`.

Al arrancar el servidor, incorpora al respaldo los archivos existentes que faltan y luego restaura en uploads los archivos faltantes. No sobrescribe archivos existentes. La restauración finaliza antes de aceptar peticiones. Los errores de configuración/permisos aparecen en los logs y deben corregirse para arrancar.

**Antes del primer despliegue con esta función:** copiar la carpeta uploads actual a `uploads-backup` desde el administrador de archivos (o SSH). El despliegue podría borrar uploads antes de que el nuevo código tenga oportunidad de respaldarlo. Verificar cantidad de archivos y probar que la carpeta externa sobreviva al deploy. Esta función no recupera archivos previamente perdidos sin una copia.

Las imágenes subidas manualmente por FTP o administrador de archivos no generan un respaldo inmediato; copiarlas también al respaldo o reiniciar el servicio para incorporarlas. Los archivos borrados de uploads se conservan en el respaldo y se restaurarán al reiniciar: es un respaldo de conservación, no una sincronización de borrados. No modifica registros ni URLs de la base.

El respaldo local protege contra el reemplazo del directorio del sitio, pero reside en el mismo servidor. Conviene conservar además la copia descargada en la computadora.
