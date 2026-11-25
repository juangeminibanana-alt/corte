# Acceso a CUTGC desde Windows y Android

El ejecutable y el APK conservan su interfaz empaquetada, sus puentes nativos y
sus datos sin conexión. El cliente nativo hace las solicitudes HTTPS al origen
fijo de Corte; nunca entrega su credencial a JavaScript ni carga la web remota
como interfaz de la app.

## Origen de la distribución

Desde 2.7, define `CUTGC_WEB_ORIGIN` antes de compilar Vite y conserva el mismo valor al compilar Android o Windows.
Para el servicio de Vercel el valor configurado es `https://cutgc-estudio.vercel.app`. El backend usa esa misma
URL como `CORTE_PUBLIC_URL` para crear los enlaces de autorización. El navegador que visita el sitio envía
sus peticiones a su propio origen. Las pantallas embarcadas delegan las solicitudes autenticadas al transporte nativo.

Android fija el origen en `BuildConfig.ORIGEN_SERVICIO`. Windows lo incluye dentro del ejecutable y comprueba
el marcador `ui/cutgc-servicio.json` al arrancar. Ambos empaquetados comprueban el marcador generado por Vite.
El valor predeterminado de los builds históricos o sin variable es `https://corte-e-book-21589.web.app`.

Al instalar una compilación con otro origen, vuelve a iniciar sesión. Las credenciales y los intentos de acceso
se guardan por separado para cada servicio. La bóveda anterior queda en el dispositivo y los datos y las
operaciones pendientes siguen sujetos a las comprobaciones de propietario y espacio de la cuenta.
La identidad de Firebase, Firestore y las autorizaciones oficiales de TikTok conservan sus propios emisores.
La integración LAN anterior conserva su callback registrado en el portapapeles para esas instalaciones.

En PowerShell, desde la raíz del repositorio, se pueden generar las dos distribuciones con el mismo origen.

```powershell
$env:CUTGC_WEB_ORIGIN = 'https://cutgc-estudio.vercel.app'
powershell -ExecutionPolicy Bypass -File scripts/build_android.ps1
powershell -ExecutionPolicy Bypass -File scripts/build_windows.ps1
```

## Inicio de sesión desde la versión 2.4.24

Una actualización conserva la sesión cifrada que ya existe. Cuando hace falta
identificarse, el creador elige **Continuar con Google** dentro de CUTGC.

- En **Android**, el selector de cuentas del sistema obtiene la identidad de
  Google para CUTGC. La app nativa la verifica con Firebase y canjea el ID token
  de Firebase en `POST /api/native/auth/google`. Android almacena la credencial
  del dispositivo en su bóveda vinculada a Android Keystore.
- En **Windows**, CUTGC abre una ventana de Microsoft Edge para el acceso de
  Google y prepara el retorno a la aplicación con PKCE S256 y un valor aleatorio
  de estado. La pantalla de acceso envía el ID token
  de Firebase, el desafío y el estado a `POST /api/native/auth/windows/code`.
  Windows recibe un código temporal y envía su verificador y el estado a
  `POST /api/native/auth/windows/exchange`. Tras comprobar la identidad vigente
  del creador, el servidor entrega la credencial a la app, que la protege con DPAPI.

El código de Windows dura 90 segundos y admite un solo canje. Cada ID token de
Firebase se admite una sola vez para este registro de dispositivo. El servidor
comprueba que el inicio de sesión en Google sea reciente y aplica las reglas de
acceso de la cuenta. Los pedidos y el historial siguen asociados al mismo creador.

## Aprobación por código en instalaciones anteriores

Todos los POST envían JSON, `Origin` con el origen HTTPS de la distribución y
`X-CH-Hub: 1`. Los endpoints de inicio/sondeo no llevan cookies ni Authorization.

1. El nativo genera un verifier aleatorio PKCE de 43–128 caracteres
   `[A-Za-z0-9._~-]`. Envía `POST /api/native/auth/start` con
   `{platform: "windows" | "android", name: "nombre de hasta 80 caracteres",
   code_challenge: "base64url sin padding de SHA256(verifier)"}`.
2. Recibe `{request_id, user_code, verification_uri, expires_in: 600, interval: 3}`.
   Abre `verification_uri` en el navegador del sistema. No abre Google dentro
   de WebView2 ni Android WebView. El verifier y request_id quedan en el nativo.
3. La web exige la sesión Google owner existente. Consulta
   `GET /api/native/auth/request?codigo=XXXX-XXXX`, muestra nombre/sistema/código
   y pide aprobación explícita. `POST /api/native/auth/approve` o `/deny` recibe
   `{user_code}` y conserva los controles de cookie, Origin y CSRF.
4. Cada 3 segundos el nativo envía `POST /api/native/auth/poll` con
   `{request_id, code_verifier}`. `202 {estado: "pendiente"}` continúa;
   `429` respeta `Retry-After`; `403` denegado y `410` vencido terminan el intento.
5. Una única entrega devuelve `200 {estado: "autorizado", device_id,
   token: "corte_native_v1_<43 caracteres base64url>", expires_at,
   owner: {uid, email}}`. El token dura 30 días. Se persiste cifrado con DPAPI
   en Windows o AndroidKeystore en Android antes de anunciar éxito.

La entrega del token es de un solo uso, serializada con SQLite. Repetir el canje
después del éxito devuelve `409 autorizacion_entregada`: si se perdió la respuesta,
hay que iniciar otra autorización. No existe un caché de respuesta con tokens.

## Usar y revocar

El transporte nativo añade `Authorization: Bearer corte_native_v1_…` para la API
de negocio e imágenes. El gateway solo reenvía este formato exacto; los tokens
Google, Basic y otras cabeceras Authorization no pasan. La API valida el hash,
caducidad y revocación del dispositivo, y consulta el usuario Firebase vivo:
owner permitido, correo verificado, proveedor Google, no deshabilitado y sin
revocación posterior a la autorización Google que aprobó el dispositivo.

Todo `POST /api/cloud/import` con bearer exige además
`X-Corte-Expected-Creator: <open_id exacto>`: de 1 a 256 caracteres ASCII visibles,
sin espacios ni codificación adicional. El broker nativo obtiene ese OID mediante
`GET /api/native/session`; no lo entrega a JavaScript. El gateway solo reenvía
esta cabecera junto con un bearer nativo bien formado. El servidor adquiere el
mismo mutex de las mutaciones de cuenta, compara el OID vivo de la bóveda y
mantiene el mutex hasta terminar la importación. Si falta, es inválido, difiere o
no hay cuenta conectada, devuelve `409 cuenta_cambio_sin_importar`, sin escribir
ni devolver identificadores. Esto también se exige al importar un archivo desde
el diálogo de Windows. La importación manual del navegador con cookie conserva
su contrato actual y no necesita esta cabecera.

`GET /api/native/session` exige bearer y devuelve estado, device_id, expires_at y
owner. Puede incluir `tiktok_open_id` y `username`, exclusivamente para que el
broker nativo decida si una migración local corresponde a la misma cuenta.
**Estos identificadores nunca se trasladan al JavaScript de la UI local.** Un
username coincidente por sí solo no prueba que una copia antigua sea de esa cuenta.

`POST /api/native/devices/self/revoke {}` cierra el acceso del propio dispositivo.
Con cookie Google owner, `GET /api/native/devices` lista sus dispositivos y
`POST /api/native/devices/<device_id>/revoke {}` revoca uno. Un bearer no puede
aprobar otros dispositivos, listar/revocar los ajenos ni administrar sesiones
Google (`/api/cloud/login`, `/logout`, `/session`, `/config`).

Un `401 sesion_nativa_invalida` requiere reconectar. Un
`503 identidad_no_disponible` es un fallo temporal del proveedor: mantener la
credencial cifrada y la copia local; reintentar sin afirmar que fue revocada.

Los tokens solo existen en la respuesta HTTPS y en la memoria/almacén cifrado del
cliente. `native.sqlite`, dentro del volumen persistente existente, conserva
hashes SHA256 de tokens, HMAC de códigos/request_id, estados y metadatos de
dispositivos. No modifica credenciales ni IAM del proyecto Google compartido.

## OAuth de TikTok desde la app

Las llamadas bearer a `POST /api/auth/link` y `POST /api/display/conectar` registran
el hash del state generado, el callback exacto y el dispositivo que lo inició,
durante 10 minutos. Esto permite que el navegador externo vuelva sin cookie
Google únicamente a ese callback registrado, mientras el dispositivo y su owner
sigan autorizados. Los servicios originales siguen validando y consumiendo su
state de un solo uso y PKCE de Display. No se exponen otros endpoints anónimos.

## Datos sin conexión

Preservar copia/caché/cola nativas, op_id y revisiones. Los lotes siguen limitados
a 200 operaciones, pero además deben quedar por debajo de los 256 KB de la API
cloud; agrupar por bytes UTF-8, no solo por cantidad. El gateway limita respuestas
a 20 MB. El snapshot actual contiene órdenes recientes y una selección de videos;
no representa una réplica histórica completa de la SQLite original de Windows.
