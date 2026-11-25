import {createHmac} from 'node:crypto';

const directorio = 'cutgc-ensayo-frio';
const rutaNonce = '/dev/shm/' + directorio + '/nonce';
const campos = ['CORTE_VERCEL_RUNTIME_SECRET', 'CORTE_SESSION_SECRET', 'CORTE_ENCRYPTION_KEY'];

// Cada comando vive en la sesión indicada. flock sobre el directorio serializa la
// creación y O_TMPFILE permite publicar un archivo completo sin reemplazar otro.
const preparar = String.raw`import fcntl, os, stat, sys

def validar(condicion):
    if not condicion:
        raise ValueError()

def crear_o_validar(nombre):
    raiz = os.open('/dev/shm', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    padre = os.fstat(raiz)
    validar(padre.st_uid in (0, os.geteuid()) and
            (not padre.st_mode & 0o022 or padre.st_mode & stat.S_ISVTX))
    with open('/proc/self/fdinfo/%d' % raiz) as info:
        montaje = next(linea.split()[1] for linea in info if linea.startswith('mnt_id:'))
    with open('/proc/self/mountinfo') as info:
        validar(any(linea.split()[0] == montaje and linea.split()[4] == '/dev/shm'
                    and linea.split(' - ', 1)[1].split()[0] == 'tmpfs' for linea in info))
    validar(nombre not in ('.', '..') and '/' not in nombre)
    try:
        os.mkdir(nombre, mode=0o700, dir_fd=raiz)
    except FileExistsError:
        pass
    carpeta = os.open(nombre, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=raiz)
    datos = os.fstat(carpeta)
    validar(datos.st_dev == padre.st_dev and datos.st_uid == os.geteuid()
            and stat.S_IMODE(datos.st_mode) == 0o700)
    fcntl.flock(carpeta, fcntl.LOCK_EX)
    try:
        archivo = os.open('nonce', os.O_PATH | os.O_NOFOLLOW, dir_fd=carpeta)
    except FileNotFoundError:
        temporal = os.open('.', os.O_TMPFILE | os.O_RDWR, 0o600, dir_fd=carpeta)
        os.fchmod(temporal, 0o600)
        validar(os.write(temporal, os.urandom(32)) == 32)
        os.link('/proc/self/fd/%d' % temporal, 'nonce', dst_dir_fd=carpeta, follow_symlinks=True)
        os.close(temporal)
        archivo = os.open('nonce', os.O_PATH | os.O_NOFOLLOW, dir_fd=carpeta)
    fichero = os.fstat(archivo)
    validar(stat.S_ISREG(fichero.st_mode) and stat.S_IMODE(fichero.st_mode) == 0o600
            and fichero.st_dev == datos.st_dev and fichero.st_uid == os.geteuid()
            and fichero.st_nlink == 1 and fichero.st_size == 32)
    os.close(archivo)
    os.close(carpeta)
    os.close(raiz)

try:
    crear_o_validar(sys.argv[1])
except Exception:
    sys.exit(1)
`;

export async function clavesFrio(session) {
  let nonce;
  try {
    const resultado = await session.runCommand({cmd:'python3.13', args:['-I', '-B', '-c', preparar, directorio]});
    if (resultado.exitCode !== 0) throw new Error();
    nonce = await session.readFileToBuffer({path:rutaNonce});
    if (!Buffer.isBuffer(nonce) || nonce.length !== 32) throw new Error();
    return Object.fromEntries(campos.map(campo => [
      campo, createHmac('sha256', nonce).update('cutgc/ensayo-frio/v1/' + campo).digest('base64url'),
    ]));
  } catch {
    throw new Error('No se pudieron preparar las claves temporales de la sesión.');
  } finally {
    if (Buffer.isBuffer(nonce)) nonce.fill(0);
  }
}
