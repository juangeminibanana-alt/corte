# Desplegar CUTGC y trasladar una instalación existente

Esta guía lleva una instalación de Google con SQLite y objetos en Firebase Storage a un estudio alojado en Vercel. La Function de Vercel recibe las solicitudes, una Sandbox ejecuta Flask y Gunicorn, y un único proceso mantiene el bloqueo de escritura sobre el Drive. Android y Windows usan el origen HTTPS incluido en cada compilación. El traslado sólo termina cuando el titular abre sus datos en ese origen y se comprueba qué servicio reciben los clientes anteriores.

Ejecuta los comandos desde un **checkout nuevo del SHA completo de la rama pública entregada**. Ese SHA es la fuente del candidato para este corte. Comprueba primero que el árbol esté limpio y que incluya las herramientas indicadas aquí. La edición pública de producción verifica la identidad de los recursos, con huellas para los identificadores opacos, en `vercel/backend/wif.mjs`. En otra instalación se necesita una entrega preparada y revisada para esa instalación. Conserva esas validaciones.

## Preparar la ventana

Usa Bash en Linux, WSL con su sistema de archivos Linux o Google Cloud Shell, GNU tar, jq, Python 3.12 o posterior, Node 24, npm, las CLI de Google Cloud y Vercel, y SSH con la huella del servidor verificada. El agente de la PC puede ejecutar el traslado desde una terminal administrativa y el titular puede usar el navegador de la PC para la aceptación. La terminal que restaura necesita, a la vez, acceso al origen, al bucket y al proyecto correcto de Vercel.

Rellena los siguientes valores desde el checkout, el proyecto vinculado en el panel de Vercel y la consola autorizada de Google. Registra localmente cada resultado. Esta guía no requiere un informe anterior para identificar los recursos. Mantén las credenciales en el proveedor de identidades o gestor autorizado. Las variables de la tabla nombran destinos y archivos, no contienen el material criptográfico.

| Variables de la terminal | Qué designan |
| --- | --- |
| `REVISION_PUBLICA` | SHA completo del commit público de entrega solicitado por el titular. Úsalo tanto en la máquina de compilación nativa como en la terminal del operador. |
| `VERCEL_SCOPE`, `PROYECTO_VERCEL`, `ID_EQUIPO`, `ID_PROYECTO` | Equipo y proyecto vinculados. |
| `CANDIDATO`, `ANTERIOR`, `CUTGC_WEB_ORIGIN` | Despliegue nuevo que se registrará al final de la preparación, despliegue que actualmente sirve producción y origen HTTPS canónico sin barra final. |
| `CUTGC_DRIVE_NAME`, `CUTGC_SANDBOX_NAME`, `CUTGC_SANDBOX_SNAPSHOT` | Drive de producción, Sandbox del servidor e imagen aprobada del runtime. |
| `PROYECTO_GOOGLE`, `ZONA_VM`, `NOMBRE_VM`, `BUCKET_ORIGINAL` | Recursos del origen. El nombre del bucket se introduce sin el prefijo `gs://`. |
| `HOST_SSH`, `UNIDAD_VM`, `CONTENEDOR_VM`, `RUTA_DATOS_VM` | Alias de la configuración SSH privada que llega a la VM, unidad systemd, contenedor escritor y directorio de datos en el volumen comprobado. |
| `BASE_CIFRADA`, `UIDS_ARCHIVO` | Directorio privado de transferencia y archivo privado con un UID autorizado por línea. Incluye cada UID con objetos CUTGC. |
| `ORIGEN_LEGADO`, `DAEMON`, `REGION` | Origen HTTPS de los clientes anteriores y, si se usa, nombre y región del vigilante de segundo plano. |

Trabaja en un checkout nuevo, conserva los cambios locales y fija las rutas de transferencia fuera del repositorio y de las carpetas sincronizadas o públicas.

```bash
set -euo pipefail
set +x
umask 077
test "$(git rev-parse HEAD)" = "${REVISION_PUBLICA:?}"
test -z "$(git status --porcelain)"
test -f vercel/backend/aprovisionar.mjs
test -f cloud/vercel_runtime/traslado.py
test -f cloud/google/medir_origen.sh
test -d "${BASE_CIFRADA:?}"
TRANSFERENCIA=$(mktemp -d "$BASE_CIFRADA/traslado.XXXXXXXX")
export TMPDIR="$TRANSFERENCIA/tmp"
mkdir -m 700 "$TMPDIR"
python3 -m venv "$TRANSFERENCIA/venv"
source "$TRANSFERENCIA/venv/bin/activate"
python -m pip install -r cloud/requirements.txt
export PYTHONPATH=.:hub
python -c 'from google.cloud import storage; from cloud.vercel_runtime import archivos, traslado'
npm --prefix vercel ci --omit=dev --ignore-scripts
node vercel/backend/aprovisionar.mjs --help
```

El archivo ZIP de la aplicación contiene datos en claro, incluidas las bases de datos y los respaldos privados. Verifica el cifrado y la capacidad disponibles también para los temporales de Python. Conserva espacio para el árbol extraído, el ZIP, una segunda extracción para verificarlo y la mayor base con sus journals. El Drive necesita el total lógico del árbol y objetos, espacio de verificación de SQLite y margen operativo. La sesión de mantenimiento necesita además espacio temporal para el ZIP.

## Construir el candidato desde la revisión pública

1. Registra el origen canónico de la instalación y el despliegue que sirve ese alias. En la terminal privada, verifica la cuenta y vincula un proyecto **existente** desde la raíz del checkout. Revisa el equipo y el proyecto antes de operar. Si el corte ya sucedió y la versión solicitada está sirviendo, verifica el escritor vigente y el acceso del titular y cierra la operación. Si el Drive contiene un traslado parcial, coteja su manifiesto antes de reanudar.

```bash
vercel whoami
# Ejecutar si la carpeta carece de vínculo
# vercel link --yes --scope "$VERCEL_SCOPE" --project "$PROYECTO_VERCEL"
jq -e --arg p "$ID_PROYECTO" --arg e "$ID_EQUIPO" \
  '.projectId == $p and .orgId == $e' .vercel/project.json >/dev/null
vercel inspect "$ANTERIOR" --scope "$VERCEL_SCOPE"
export CUTGC_WEB_ORIGIN
```

2. Prepara los dos instaladores en Windows con el mismo checkout. Comprueba sus dependencias de compilación, el SDK y JDK de Android, la configuración Google y el certificado de la variante que distribuirás. Conserva por separado sus claves de firma. En PowerShell, configura `CUTGC_WEB_ORIGIN` con la URL canónica antes del build. El script construye la interfaz compartida, invoca PyInstaller y Gradle y compara los recursos web de los dos paquetes.

```powershell
if ((git rev-parse HEAD) -ne $env:REVISION_PUBLICA) { throw 'Revisión incorrecta' }
if (-not $env:CUTGC_WEB_ORIGIN) { throw 'Configura el origen canónico' }
.\scripts\build_apps.ps1 -Online
```

3. Comprueba el APK firmado y el ZIP resultante de `dist/` con sus herramientas de plataforma, pruébalos y conserva sus SHA-256 en el registro privado de la compilación. Coloca una copia de esos dos archivos en un directorio independiente `ENTREGA`. Si ya dispones de un manifiesto de esos mismos bytes, consérvalo. Para una entrega recién compilada puedes crearlo con este bloque en Linux. Define `APK` y `ZIP_WINDOWS` como **nombres de archivo** dentro de ese directorio. Los nombres deben incluir la versión de `version.json`. Usa valores de entorno equivalentes a los de la compilación en Windows.

```bash
export ENTREGA APK ZIP_WINDOWS CUTGC_WEB_ORIGIN
python - <<'PYMAN'
import hashlib, json, os, zipfile
from pathlib import Path

base = Path(os.environ["ENTREGA"])
manifest = {"origen": os.environ["CUTGC_WEB_ORIGIN"]}
for platform, var in [("android", "APK"), ("windows", "ZIP_WINDOWS")]:
    name = os.environ[var]
    if name != Path(name).name:
        raise ValueError("Indica un nombre de archivo de la entrega")
    with (base / name).open("rb") as stream:
        manifest[platform] = {"nombre": name, "sha256": hashlib.file_digest(stream, "sha256").hexdigest()}
with zipfile.ZipFile(base / os.environ["APK"]) as app:
    manifest["index_html_sha256"] = hashlib.sha256(app.read("assets/web/index.html")).hexdigest()
with (base / "binarios.json").open("x", encoding="utf-8") as out:
    json.dump(manifest, out, indent=2)
PYMAN
```

4. Construye el árbol de producto en la carpeta privada y el runtime en un segundo checkout limpio del SHA público. `preparar_fuentes_vercel.py` selecciona las fuentes y comprueba nombre, hashes, índices y origen de los instaladores. Guarda la interfaz del APK en `release-native/ui` y coteja sus recursos con el cliente de Windows. La receta de Vercel compila las fuentes y usa esa copia común en `ui/dist` para empaquetar el sitio y el runtime. Para una reconstrucción offline, añade `--wheelhouse "$WHEELS" --python-archive "$CPYTHON"` a `build.py` con los archivos del lock y del intérprete declarado en el checkout. Sin esas opciones el constructor obtiene los insumos de la distribución.

```bash
repo=$PWD
producto="$TRANSFERENCIA/producto"
runtime_src="$TRANSFERENCIA/fuentes-runtime"
tar_runtime="$TRANSFERENCIA/runtime.tar.gz"
python scripts/preparar_fuentes_vercel.py "$producto" --entrega "$ENTREGA"
(
  cd "$producto"
  npm --prefix ui ci --ignore-scripts --no-audit --no-fund
  npm --prefix vercel ci --omit=dev --ignore-scripts --no-audit --no-fund
  VERCEL_ENV=production CUTGC_RUNTIME_GOOGLE_WIF=1 CUTGC_WIF_PRODUCCION=1 \
    bash scripts/compilar_entrega_vercel.sh
)
git worktree add --detach "$runtime_src" "$REVISION_PUBLICA"
cp -R "$producto/ui/dist" "$runtime_src/ui/dist"
(cd "$runtime_src" && python cloud/vercel_runtime/build.py "$tar_runtime")
sha_runtime=$(sha256sum "$tar_runtime" | cut -d' ' -f1)
python scripts/archivar_producto_vercel.py "$producto/.vercel/output" "$ENTREGA" \
  "$TRANSFERENCIA/estudio.tar.gz"
```

5. Comprueba los `SHA256SUMS` de los tar en dos directorios de extracción separados. Registra el SHA del tar del runtime y crea el snapshot con `node vercel/backend/aprovisionar.mjs snapshot "$tar_runtime" "$sha_runtime" "$REGION"`. Registra el identificador que devuelve, confirma región y estado y configura `CUTGC_SANDBOX_SNAPSHOT` en Production para este candidato, sin alterar el entorno del despliegue que sigue público. Si ya existe un snapshot, sólo úsalo cuando su recibo de preparación vincule exactamente esos bytes, el build correcto y el recurso real. En la terminal conserva la misma variable exportada.

6. Publica el candidato **sin reasignar el dominio**. Vincula el directorio preparado al proyecto existente y vuelve a comprobar los dos identificadores en esa carpeta. La vía de build remoto construye también la imagen del vigilante desde las fuentes seleccionadas.

```bash
(
  cd "$producto"
  vercel link --yes --scope "$VERCEL_SCOPE" --project "$PROYECTO_VERCEL"
  jq -e --arg p "$ID_PROYECTO" --arg e "$ID_EQUIPO" \
    '.projectId == $p and .orgId == $e' .vercel/project.json >/dev/null
  vercel deploy --prod --skip-domain --archive=tgz --scope "$VERCEL_SCOPE"
)
```

Si usas el Build Output local, sustituye únicamente la línea `vercel deploy` del bloque anterior por la siguiente secuencia, en esa misma carpeta vinculada y cifrada. `vercel pull` prepara metadatos y variables privadas locales. Mantén su `.vercel/` bajo control del operador. Tras el build usa el archivador para volver a cotejar la salida efectiva con los instaladores.

```bash
vercel pull --yes --environment=production --scope "$VERCEL_SCOPE"
CUTGC_WIF_PRODUCCION=1 CUTGC_RUNTIME_GOOGLE_WIF=1 CUTGC_VERCEL_RELEASE_DIR=release-native \
  vercel build --prod --scope "$VERCEL_SCOPE"
python "$repo/scripts/archivar_producto_vercel.py" "$PWD/.vercel/output" "$ENTREGA" \
  "$TRANSFERENCIA/estudio-prebuilt.tar.gz"
vercel deploy --prebuilt --prod --skip-domain --scope "$VERCEL_SCOPE"
```

Registra `CANDIDATO` desde el resultado real y consulta `vercel inspect "$CANDIDATO" --scope "$VERCEL_SCOPE"`. Verifica Production y READY, la Function, el middleware de cargas, la imagen del vigilante, su región y escala cero, y la configuración de paso de cuerpos de solicitudes. Compara estáticos, descargas, manifiestos y código de la Function con el Build Output preparado en esta revisión. Si el prebuilt carece del vigilante, emplea la vía de fuentes y registra el nuevo candidato. El dominio debe continuar en `ANTERIOR`. El hostname inmutable permite comprobar la protección de Vercel y los estáticos. La API exige el dominio canónico y responde 421 con otro host.

La reutilización de un despliegue anterior exige evidencia reproducible de equivalencia con el SHA público **en todos** los artefactos aplicables. Esto incluye runtime, guardas, Function, middleware, instaladores, interfaz, configuración efectiva de Production y daemon. Ningún ID anterior demuestra esa equivalencia por sí solo.

## Comprobar ambos extremos con el origen activo

1. Comprueba que el deployment lleva el origen exacto, las dos banderas de identidad federada `CUTGC_WIF_PRODUCCION` y `CUTGC_RUNTIME_GOOGLE_WIF` activas, `CORTE_VERCEL_DATA_MODE=existing` y el snapshot aprobado. Verifica por metadatos y antecedentes de aprovisionamiento las versiones históricas de `CORTE_SESSION_SECRET` y `CORTE_ENCRYPTION_KEY`, la configuración Firebase y del titular y la configuración privada del canal Function–Sandbox. Conserva las versiones originales que abren las sesiones y bóvedas. Confirma la identidad federada de ejecución y revisa los resultados del ensayo ya efectuado con Firebase, FCM y Vertex. Ese ensayo consumió la validación de FCM y la llamada sintética a Vertex previstas para el corte. Una sesión de CLI o un inventario con permisos de metadatos por sí solos no demuestran acceso de restauración.

2. Prueba la identidad del SDK con el mismo usuario y entorno que usará el restaurador. Contrasta por separado el **ID exacto** y la región del snapshot con el registro de preparación. Un Drive desmontado puede contener datos de un corte anterior. Comprueba su historial y si está vacío, en restauración o ya migrado, antes de decidir el siguiente paso.

```bash
export CUTGC_DRIVE_NAME CUTGC_SANDBOX_SNAPSHOT
(
  cd vercel
  node --input-type=module -e '
    import { Drive } from "@vercel/sandbox";
    import { esDriveProduccion, esSnapshotProduccion } from "./backend/wif.mjs";
    const d = await Drive.get({ name: process.env.CUTGC_DRIVE_NAME });
    if (!esDriveProduccion(d) || d.currentSessionId || d.currentSandboxName ||
        !esSnapshotProduccion(process.env.CUTGC_SANDBOX_SNAPSHOT)) {
      throw Error("Revisar el destino y el estado del traslado.");
    }
    console.log("Drive reconocido y libre. Capacidad en bytes", d.maxSize);'
)
```

3. Verifica el estado de la VM y el canal de administración que permitirá detenerla y recuperarla. Aquí `HOST_SSH` es un alias de OpenSSH con el usuario, la huella conocida y el túnel autorizado ya configurados. `medir_origen.sh` exige el UUID del disco que espera esa entrega, mide bytes lógicos y temporales e indica el estado del escritor. Comprueba además la salud de la aplicación por su API y una lectura privada en el origen anterior.

```bash
vm() { ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes "$HOST_SSH" "$@"; }
gcloud compute instances describe "$NOMBRE_VM" --project="$PROYECTO_GOOGLE" \
  --zone="$ZONA_VM" --format='value(status)'
vm 'sudo -n bash -s' < cloud/google/medir_origen.sh
```

4. Contrasta el inventario de todos los prefijos `users/<uid>/corte/` del bucket con `UIDS_ARCHIVO`. Prueba desde el mismo Python la enumeración y la lectura con Google Application Default Credentials. Haz un ensayo en almacenamiento aislado y conserva resultados agregados de restauración y recuperación. Si el sistema está vacío, documenta ese resultado; el exportador aún necesita al menos un UID válido, por ejemplo el de la cuenta titular. Prepara la lista privada de prendas, pedidos, respaldos y videos que el titular reconozca. Registra la hora, el despliegue anterior y los valores esperados antes de pausar.

## Restringir el acceso y detener el escritor

En Vercel Hobby, si hay capacidad disponible en las reglas personalizadas del WAF, se puede restringir temporalmente el hostname canónico. Desde el panel del proyecto revisa también el orden y cualquier borrador existente. Configura una regla con `Hostname Equals <host canónico>` **y** `IP Address Is not any of <salidas públicas exclusivas y estables de la PC>`, con acción `Deny`. Considera IPv4 e IPv6. Comprueba en la PC que llega a la aplicación anterior y desde una segunda red que el WAF bloquea la misma URL. El WAF identifica la red. La identificación personal sigue correspondiendo al login de CUTGC. Esta ventana interrumpe a los demás clientes del dominio, incluidos callbacks que lleguen desde otras redes. [Condiciones de las reglas](https://vercel.com/docs/vercel-firewall/vercel-waf/rule-configuration) · [Límites del WAF](https://vercel.com/docs/vercel-firewall/vercel-waf/usage-and-pricing)

Verifica primero que los clientes instalados que siguen usando el origen histórico tengan una ruta compatible al escritor elegido o una actualización que conserve el acceso y los datos. La variante APK de desarrollo usa otro paquete y sirve para pruebas. La actualización de una instalación oficial exige su misma identidad y firma Android. Si hace falta interrumpir un contrato público, explica el impacto al titular antes de hacerlo. Confirma el estado de publicaciones pendientes y la ausencia de un segundo planificador. Suspende los demás canales de escritura que la instalación tenga sobre el bucket o el origen. Mantén desactivado el mantenimiento del destino. Si la verificación previa falla, el servicio antiguo puede seguir en línea mientras se repara el acceso. Al iniciar la pausa, detén la unidad de la aplicación y verifica por separado que Docker pudo responder y que el contenedor ya no está en ejecución. El ejemplo valida los parámetros que recibirá la shell remota.

```bash
[[ "$UNIDAD_VM" =~ ^[A-Za-z0-9_-]+\.service$ ]]
[[ "$CONTENEDOR_VM" =~ ^[A-Za-z0-9_-]+$ ]]
[[ "$RUTA_DATOS_VM" =~ ^/[A-Za-z0-9_/-]+$ && "$RUTA_DATOS_VM" != / ]]
vm sudo -n systemctl stop "$UNIDAD_VM"
vm bash -s -- "$UNIDAD_VM" "$CONTENEDOR_VM" <<'REMOTO'
set -eu
estado=$(systemctl show "$1" --property=ActiveState --value)
test "$estado" = inactive
contenedores=$(sudo -n docker ps -q --filter "name=^/${2}$")
test -z "$contenedores"
REMOTO
```

## Copiar, verificar y restaurar

Usa la misma sesión Bash para conservar `pipefail` y las variables. `RUTA_DATOS_VM` debe ser el directorio comprobado sobre el volumen de datos. El canal SSH cifra la transferencia. Conserva el volumen y el bucket de origen.

```bash
ORIGEN_COPIADO=$(mktemp -d "$TRANSFERENCIA/estado-origen.XXXXXXXX")
vm sudo -n tar --one-file-system --sparse -C "$RUTA_DATOS_VM" -cf - . \
  | tar --no-same-owner --no-same-permissions -C "$ORIGEN_COPIADO" -xf -
test -f "$ORIGEN_COPIADO/datos/hub.sqlite"

uids=()
while IFS= read -r id || [[ -n "$id" ]]; do
  [[ "$id" =~ ^[A-Za-z0-9_-]{1,128}$ ]] || exit 1
  uids+=(--uid "$id")
done < "$UIDS_ARCHIVO"
(( ${#uids[@]} > 0 ))
objetos="$TRANSFERENCIA/archivos"
python -m cloud.vercel_runtime.archivos exportar-firebase \
  --bucket "$BUCKET_ORIGINAL" "${uids[@]}" "$objetos"
sha256sum "$objetos/manifest.json"
python -m cloud.vercel_runtime.archivos comprobar "$objetos" --datos "$ORIGEN_COPIADO"
python -m cloud.vercel_runtime.archivos importar "$objetos" --datos "$ORIGEN_COPIADO"
python -m cloud.vercel_runtime.archivos comprobar "$objetos" --datos "$ORIGEN_COPIADO"

zip_estado="$TRANSFERENCIA/estado.zip"
python -m cloud.vercel_runtime.traslado exportar "$ORIGEN_COPIADO" "$zip_estado" --origen-detenido
python -m cloud.vercel_runtime.traslado verificar "$zip_estado"
suma=$(sha256sum "$zip_estado" | cut -d' ' -f1)
```

El exportador de Firebase descarga cada objeto con su generación de origen como condición. Coteja los totales y generaciones del bucket antes y después para detectar incorporaciones o cambios durante la pausa. La última comprobación local debe indicar cero objetos nuevos. Registra las huellas del manifiesto y el ZIP en un canal privado independiente de la copia. Verifica allí la coincidencia antes de restaurar. `traslado verificar` comprueba el manifiesto y los hashes y ejecuta `PRAGMA quick_check` sobre copias de las bases con sus archivos auxiliares.

```bash
node vercel/backend/aprovisionar.mjs restaurar \
  "$zip_estado" "$suma" "$CUTGC_DRIVE_NAME" "$CUTGC_SANDBOX_SNAPSHOT"
```

El ayudante comprueba la huella local y la de los bytes recibidos en una Sandbox temporal, monta el destino con escritura exclusiva y deshabilita la red de salida. Espera su confirmación y comprueba después que liberó el Drive. Si se corta la operación, identifica primero el montaje activo y el registro de restauración. El restaurador admite continuar la misma copia y huella si quedaron marcas de preparación. Conserva dichas marcas y el ZIP original. Una discrepancia de contenido o un Drive en uso requiere determinar su procedencia antes de proceder.

## Promover y comprobar desde el dominio real

Mantén la restricción de acceso. Revalida en el panel tanto el ID que figura en el alias como el estado READY del candidato. Desde el proyecto vinculado ejecuta lo siguiente y espera a que el alias muestre el ID exacto del candidato.

```bash
vercel promote "$CANDIDATO" --scope "$VERCEL_SCOPE"
```

El primer acceso dinámico puede iniciar Flask, recuperar la agenda y escribir en el Drive. Desde ese momento conserva el registro de escrituras y de operaciones externas. En la prueba privada, el titular debe completar estos pasos en el navegador o cliente real.

| Prueba | Qué observar |
| --- | --- |
| Identidad | Entrar con Google, recargar la aplicación, confirmar en el backend que conserva la cuenta correcta y verificar que el cierre de sesión termina el acceso. Si está habilitado el modo de varios creadores, verificar el aislamiento con otra cuenta autorizada. |
| Datos migrados | Abrir una prenda y un pedido conocidos, revisar las conexiones históricas de Shop y Display y abrir un respaldo anterior. Probar una restauración de respaldo en una copia de ensayo. |
| Video y navegación | Abrir un video propio desde el catálogo, observar que avanzan los fotogramas y regresar al catálogo. |
| Integraciones | Verificar el dominio autorizado en Firebase Authentication y los retornos registrados para Shop, TikTok, publicación, comunidad y tendencias. Contrastar rutas y barra final con el código de la versión. Un callback bloqueado por el WAF sólo puede comprobarse por completo tras abrirlo a su emisor. |
| Android y Windows | Abrir cada cliente distribuido y comprobar la sesión y una lectura privada. Registrar versión, entorno y resultado observado. |

Después de aceptar el resultado, retira sólo la regla temporal, verifica la reapertura desde otra red y comprueba las integraciones que requieran acceso externo. Controla los primeros errores de API, la agenda y la salud del escritor. Las publicaciones reales y los envíos push tienen efectos externos. Usa las operaciones que el titular haya autorizado.

Si el servicio debe trabajar con las aplicaciones cerradas y el plan cubre la ejecución, activa el vigilante en el proyecto vinculado con `vercel daemons scale "$DAEMON" "$REGION=1" --scope "$VERCEL_SCOPE"`. Verifica salud, renovación de identidad, cambio de sesión y escritor único. Calcula la cobertura usando las cuotas vigentes y el consumo real. [Daemons](https://vercel.com/docs/daemons/limits) · [Sandbox](https://vercel.com/docs/sandbox/pricing)

## Regreso y clientes anteriores

**Antes de que el destino escriba**, conserva las copias, suspende su vigilante y cualquier entrada que pueda arrancar Flask. Si la Sandbox de producción arrancó, drénala y confirma que se liberó el Drive. El primer arranque o login ya puede haber modificado datos. Determina ese estado antes de volver al origen.

```bash
# Si se activó el vigilante
vercel daemons scale "$DAEMON" "$REGION=0" --scope "$VERCEL_SCOPE"
# Si existe la sesión productiva que montó el Drive
node vercel/backend/aprovisionar.mjs drenar \
  "$CUTGC_SANDBOX_NAME" "$CUTGC_DRIVE_NAME" "$CUTGC_SANDBOX_SNAPSHOT"
```

Cuando el destino permanezca intacto, restituye el alias si llegó a moverse, con la restricción temporal aún activa. En Hobby, `rollback` admite el despliegue de producción inmediatamente anterior. Verifica su ID antes y después del cambio. Desde el canal autorizado arranca la unidad de Google y comprueba el contenedor, la salud HTTPS y una lectura privada. Un HTTP 200 de la portada sólo demuestra que se sirve el documento estático. [Rollback de Vercel](https://vercel.com/docs/cli/rollback)

```bash
# Sólo si el alias se movió y ANTERIOR es el despliegue de regreso comprobado
vercel rollback "$ANTERIOR" --scope "$VERCEL_SCOPE"
vm sudo -n systemctl start "$UNIDAD_VM"
vm systemctl is-active --quiet "$UNIDAD_VM"
vm bash -s -- "$CONTENEDOR_VM" <<'REMOTO'
set -eu
contenedores=$(sudo -n docker ps -q --filter "name=^/${1}$")
test -n "$contenedores"
REMOTO
```

**Después de una escritura, o si existe duda**, mantén detenidos ambos escritores y conserva cada estado. Exporta el destino en una sesión de mantenimiento exclusiva, compara con la copia previa, concilia los cambios y comprueba en el proveedor las publicaciones cuyo resultado sea incierto. Evita repetir un envío ambiguo. Reanuda sólo cuando la copia de regreso haya incorporado los cambios aceptados y un único escritor pueda servirla.

Los clientes antiguos pueden llevar incorporado un dominio de Firebase Hosting. En esta arquitectura Hosting sirve los estáticos y las rutas `/api/**`, `/img/**` y `/oauth/**` siguen su propio gateway a Google. La promoción de Vercel y su rollback sólo cambian los dominios de Vercel. Comprueba en `ORIGEN_LEGADO` la sesión, la API y una lectura con una versión antigua. Para mantener a esos usuarios, distribuye clientes con el origen nuevo o habilita un encaminamiento compatible hacia el escritor único. Prueba métodos, cuerpos, cargas, cookies por dominio, imágenes, SSE y callbacks antes de retirar el origen antiguo.

Cierra el registro con horas reales de pausa y apertura, revisión, escritor vigente, resultado por cliente, operaciones pendientes y comprobaciones de recuperación. Guarda las evidencias operativas en el canal privado. Para un informe público bastan resultados agregados y las comprobaciones que sigan pendientes.
