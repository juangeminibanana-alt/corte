// La release de QA ya está sellada. Sólo se sustituye este módulo en el disco efímero de su sesión.
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {Readable} from 'node:stream';

export const SHA_SNAPSHOT = '16019d0333d49a3af670a2407191af9085b62cced2e81016e826abee52c7e317';
export const SHA_ENSAYO_FRIO = 'bc67f175935008541e0e051e0545985239954c3fea81125df1e79565c8d292df';
const release = '/vercel/sandbox/corte-runtime';
const instalador = `import fcntl, hashlib, os, secrets, stat, sys
anterior, nuevo = sys.argv[1:]
destino = 'ensayo_acceso.py'
contenido = sys.stdin.buffer.read(32769)
if len(contenido) > 32768 or hashlib.sha256(contenido).hexdigest() != nuevo:
    sys.exit(2)
directorio = os.open('cloud', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
try:
    fcntl.flock(directorio, fcntl.LOCK_EX)
    fd = os.open(destino, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directorio)
    with os.fdopen(fd, 'rb') as previo:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > 32768:
            sys.exit(3)
        actual = hashlib.sha256(previo.read()).hexdigest()
    if actual == nuevo:
        sys.exit(0)
    if actual != anterior:
        sys.exit(4)
    temporal = '.ensayo-frio-' + secrets.token_hex(12)
    fd = os.open(temporal, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directorio)
    try:
        with os.fdopen(fd, 'wb') as salida:
            salida.write(contenido)
            salida.flush()
            os.fchmod(salida.fileno(), stat.S_IMODE(st.st_mode) & 0o755)
            os.fsync(salida.fileno())
        os.replace(temporal, destino, src_dir_fd=directorio, dst_dir_fd=directorio)
        os.fsync(directorio)
    finally:
        try:
            os.unlink(temporal, dir_fd=directorio)
        except FileNotFoundError:
            pass
finally:
    os.close(directorio)`;

async function fuente() {
  try {
    return await readFile(new URL('./ensayo_acceso.py',import.meta.url));
  } catch (error) {
    if (error.code !== 'ENOENT' || !import.meta.url.endsWith('/vercel/backend/overlay-frio.mjs')) throw error;
    return readFile(new URL('../../cloud/ensayo_acceso.py',import.meta.url));
  }
}

export async function prepararOverlayFrio(session) {
  const contenido = await fuente();
  if (createHash('sha256').update(contenido).digest('hex') !== SHA_ENSAYO_FRIO) {
    throw Error('El módulo de aislamiento frío empaquetado no corresponde a la revisión aprobada.');
  }
  const result = await session.runCommand({
    cmd:'./.venv/bin/python', cwd:release, args:['-I','-B','-c',instalador,SHA_SNAPSHOT,SHA_ENSAYO_FRIO],
    stdin:Readable.from([contenido]), timeoutMs:12000,
  });
  if (result.exitCode !== 0) throw Error('No se pudo verificar e instalar el módulo de aislamiento frío.');
}
