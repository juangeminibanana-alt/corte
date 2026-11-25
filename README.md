# CUTGC

CUTGC reúne los videos, prendas, pedidos y herramientas de publicación de un creador de TikTok Shop. La web y los clientes vigentes de Android y Windows comparten la interfaz de `ui/`. La versión se lee de `version.json`.

## Despliegue y migración

La guía incluye la compilación en Vercel, la restauración del disco persistente y de los archivos privados, la comprobación de los clientes y el regreso al origen. [Desplegar CUTGC](DESPLIEGUE.md)

## Compilación local

Desde la raíz, con Node 24 y npm, establece el origen HTTPS de destino antes de compilar. En Bash:

```bash
export CUTGC_WEB_ORIGIN=https://cutgc-estudio.vercel.app
npm --prefix ui ci
npm --prefix ui run build
npm --prefix ui test
npm --prefix ui test -- --config qa-nube/vitest.config.mjs
```

En Windows, la compilación conjunta empaqueta la misma interfaz en el ZIP y el APK y comprueba sus recursos. Requiere Python 3.12, JDK 17, Gradle 8.11.1, Android SDK 36, la configuración Firebase del cliente y la firma habitual de Android. Desde PowerShell:

```powershell
$env:CUTGC_WEB_ORIGIN = 'https://cutgc-estudio.vercel.app'
.\scripts\build_apps.ps1 -Online
```

Los paquetes se generan en `dist/`. Los proyectos se encuentran en `android/` y `hub/`. El backend Python está en `cloud/`, la Function y el vigilante en `vercel/` y el diseño compartido en `design-system/`. El cliente Flutter histórico está en `client_flutter/`.
