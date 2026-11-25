/** Operator-only actions. Neither the production router nor a browser imports this module. */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { esDriveProduccion, esSnapshotProduccion } from './wif.mjs';

const RUNTIME = '/vercel/sandbox/corte-runtime';
const INPUT = '/tmp/cutgc-input';
const RECEIVE = `import hashlib,os,sys
os.umask(0o077)
h = hashlib.sha256()
with open(sys.argv[1], "xb") as f:
    while chunk := sys.stdin.buffer.read(1024 * 1024):
        f.write(chunk)
        h.update(chunk)
    f.flush()
    os.fsync(f.fileno())
if h.hexdigest() != sys.argv[2]:
    raise SystemExit(2)
`;
const EXTRACT = `import os,sys,tarfile
from pathlib import Path
dest = Path(sys.argv[2])
dest.mkdir(mode=0o700)
with tarfile.open(sys.argv[1], "r:gz") as archive:
    for member in archive:
        if not (member.isdir() or member.isreg()):
            raise ValueError("tipo de entrada no válido")
        archive.extract(member, dest, filter="data")
os.unlink(sys.argv[1])
`;

async function run(session, options) {
  const result = await session.runCommand(options);
  if (result.exitCode !== 0) throw new Error('El comando del runtime terminó sin validar la operación.');
}
async function upload(session, file, sha) {
  await run(session, {cmd:'python3.13', args:['-c', RECEIVE, INPUT, sha], stdin:createReadStream(file)});
}
async function checksum(file, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('Se requiere el SHA-256 hex del artefacto.');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  if (digest.digest('hex') !== expected) throw new Error('La huella del archivo local no coincide.');
}

function validName(value) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(value)) throw new Error('Nombre de recurso no válido.');
  return value;
}
function validRegion(value) {
  if (!/^[a-z]{3}\d+$/.test(value)) throw new Error('Indica la región de Vercel.');
  return value;
}

export async function crearSnapshot(file, sha, region, sdk, resolveWheels = false) {
  validRegion(region);
  await checksum(file, sha);
  // Runtime "python3.13" is the vendor image pinned to the supported Python minor. Wheels install offline.
  const networkPolicy = resolveWheels ? {allow:[
    'pypi.org', 'files.pythonhosted.org', 'releases.astral.sh', 'github.com', 'release-assets.githubusercontent.com',
  ]} : 'deny-all';
  const sandbox = await sdk.Sandbox.create({runtime:'python3.13', ports:[], networkPolicy,
    region, persistent:false, timeout:30*60_000});
  let captured = false;
  try {
    const session = sandbox.currentSession();
    await upload(session, file, sha);
    await run(session, {cmd:'python3.13',args:['-c', EXTRACT, INPUT, RUNTIME]});
    await run(session, {cmd:'./prepare.sh',cwd:RUNTIME,args:[],env:{
      PIP_INDEX_URL:'https://pypi.org/simple', PIP_CONFIG_FILE:'/dev/null',
    }});
    const snapshot = await sandbox.snapshot({expiration:0});
    captured = true;
    return snapshot.snapshotId;
  } finally {
    if (!captured) await sandbox.stop();
  }
}

// Only the explicit operator command can reserve a brand new Drive. No files are written here.
export async function discoNuevo(name, region, sdk) {
  validName(name);
  validRegion(region);
  try {
    await sdk.Drive.get({name});
  } catch (err) {
    if (err.response?.status !== 404) throw err;
    const drive = await sdk.Drive.getOrCreate({name,region});
    if (drive.name !== name || drive.region !== region) throw new Error('El Drive devuelto no es el esperado.');
    return drive.name;
  }
  throw new Error('Ya existe ese Drive. Consérvalo o elige otro nombre para la instalación nueva.');
}

export async function restaurar(file, sha, driveName, snapshotId, sdk) {
  validName(driveName);
  if (!/^snap_[a-zA-Z0-9_-]+$/.test(snapshotId)) throw new Error('Indica el ID del snapshot revisado.');
  await checksum(file, sha);
  const drive = await sdk.Drive.get({name:driveName});
  if (drive.name !== driveName || !drive.region) throw new Error('Drive no reconocido.');
  const produccion = driveName === 'cutgc-estudio';
  if (produccion && (!esDriveProduccion(drive) || !esSnapshotProduccion(snapshotId))) {
    throw new Error('El Drive o el snapshot no corresponden al candidato de producción.');
  }
  if (drive.currentSandboxName || drive.currentSessionId) throw new Error('El Drive ya tiene un montaje activo.');
  const box = await sdk.Sandbox.create({source:{type:'snapshot',snapshotId}, mounts:{'/mnt/corte':drive},
    region:drive.region, networkPolicy:'deny-all', ports:[], persistent:false, timeout:45*60_000});
  try {
    const session = box.currentSession();
    if (produccion && (box.persistent !== false || box.region !== drive.region ||
        Object.keys(box.mounts ?? {}).length !== 1 || box.mounts['/mnt/corte']?.drive !== drive.name ||
        box.mounts['/mnt/corte']?.mode !== 'read-write' || session.sourceSnapshotId !== snapshotId ||
        session.networkPolicy !== 'deny-all')) {
      throw new Error('La sesión de restauración no confirmó el montaje y el aislamiento del destino.');
    }
    await upload(session, file, sha);
    await run(session, {cmd:'./.venv/bin/python',cwd:RUNTIME,
      args:['-m','cloud.vercel_runtime.traslado','restaurar',INPUT,'/mnt/corte']});
  } finally {
    // /tmp only belongs to this disposable VM. Never snapshot an import session or delete its Drive.
    await box.stop();
  }
}

// This test intentionally refuses a populated Drive and never opens an application database.
const WRITE_TEST = `import os,sys,sqlite3
from pathlib import Path
from cloud.vercel_runtime.storage import require_drive, verify_filesystem
root=Path('/mnt/corte')
require_drive(root)
if any(item.name != 'lost+found' for item in root.iterdir()): raise SystemExit(2)
verify_filesystem(root)
folder=root/sys.argv[1]
folder.mkdir(mode=0o700)
with sqlite3.connect(folder/'persistencia.sqlite') as db:
    assert db.execute('PRAGMA journal_mode=WAL').fetchone()[0]=='wal'
    db.execute('PRAGMA synchronous=FULL')
    db.execute('CREATE TABLE confirmacion(id TEXT)')
    db.execute('INSERT INTO confirmacion VALUES (?)',(sys.argv[1],))
    db.commit()
    assert db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0]==0
`;
const READ_TEST = `import sys,sqlite3
from pathlib import Path
from contextlib import closing
from cloud.vercel_runtime.storage import require_drive
root=Path('/mnt/corte')
require_drive(root)
folder=root/sys.argv[1]
file=folder/'persistencia.sqlite'
with closing(sqlite3.connect(file.as_uri()+'?mode=ro&immutable=1',uri=True)) as db:
    assert db.execute('PRAGMA integrity_check').fetchone()==('ok',)
    assert db.execute('SELECT id FROM confirmacion').fetchall()==[(sys.argv[1],)]
file.unlink()
folder.rmdir()
`;

export async function probarPersistencia(driveName, snapshotId, sdk) {
  validName(driveName);
  if (!/^snap_[a-zA-Z0-9_-]+$/.test(snapshotId)) throw new Error('Indica el ID del snapshot revisado.');
  const drive = await sdk.Drive.get({name:driveName});
  if (drive.name !== driveName || !drive.region) throw new Error('Drive no reconocido.');
  const nonce = '.qa-cutgc-' + randomUUID();
  const sessions = [];
  for (const program of [WRITE_TEST, READ_TEST]) {
    const box = await sdk.Sandbox.create({source:{type:'snapshot',snapshotId}, mounts:{'/mnt/corte':drive},
      region:drive.region, networkPolicy:'deny-all', ports:[], persistent:false, timeout:5*60_000});
    try {
      const session = box.currentSession();
      if (!session.sessionId || sessions.includes(session.sessionId)) throw new Error('Se necesitan dos sesiones independientes.');
      await run(session,{cmd:'./.venv/bin/python',cwd:RUNTIME,args:['-c',program,nonce]});
      sessions.push(session.sessionId);
    } finally {
      await box.stop();
    }
  }
  return {drive:drive.name, region:drive.region, snapshot:snapshotId, sesiones:sessions,
    wal:true, bloqueoEntreProcesos:true, checkpoint:true, fsyncDirectorio:true, filaRecuperada:true, integridad:'ok'};
}

export async function drenar(name, driveName, snapshotId, sdk) {
  validName(name);
  validName(driveName);
  const box = await sdk.Sandbox.get({name,resume:false});
  const mounted = box.mounts?.['/mnt/corte'];
  if (box.tags?.cutgc !== 'backend' || box.tags?.release !== snapshotId ||
      mounted?.drive !== driveName || mounted.mode !== 'read-write') {
    throw new Error('Verifica el sandbox, el Drive y el snapshot antes del cierre.');
  }
  // Never let a stale handle stop its replacement. No request path goes through this operator command.
  let session;
  try { session = box.currentSession(); }
  catch (e) { if (e.message.startsWith('No active session.')) return; throw e; }
  if (session.status === 'stopped') return;
  if (session.status !== 'running') throw new Error('Espera a que termine el cambio de sesión en curso.');
  await run(session,{cmd:'./drain.sh',cwd:RUNTIME,args:[]});
  await session.stop();
}

const usage = 'snapshot ARCHIVO_TAR_GZ SHA256 REGION | snapshot-con-pypi ARCHIVO_TAR_GZ SHA256 REGION | disco-nuevo NOMBRE REGION | restaurar ARCHIVO_ZIP SHA256 DRIVE SNAPSHOT | probar-persistencia DRIVE_VACIO SNAPSHOT | drenar SANDBOX DRIVE SNAPSHOT';
async function main(argv) {
  const [action,...args] = argv;
  if (action === '--help') { console.log(usage); return; }
  const expected = {snapshot:3, 'snapshot-con-pypi':3, 'disco-nuevo':2, restaurar:4, 'probar-persistencia':2, drenar:3};
  if (expected[action] !== args.length) throw new Error('Uso: ' + usage);
  const sdk = await import('@vercel/sandbox');
  if (action === 'probar-persistencia') console.log(JSON.stringify(await probarPersistencia(...args,sdk),null,2));
  if (action === 'drenar') { await drenar(...args,sdk); console.log('Sesión cerrada.'); }
  if (action === 'disco-nuevo') console.log('Drive disponible:', await discoNuevo(...args,sdk));
  if (action === 'snapshot' || action === 'snapshot-con-pypi') {
    console.log('CUTGC_SANDBOX_SNAPSHOT=' + await crearSnapshot(...args,sdk,action === 'snapshot-con-pypi'));
  }
  if (action === 'restaurar') { await restaurar(...args,sdk); console.log('Restauración validada.'); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    // SDK failures may include URLs or upstream payloads. Never print request headers or command outputs.
    console.error('No se completó la operación.', error.response?.status ? 'HTTP ' + error.response.status :
      error.constructor === Error && !error.cause && !('request' in error) && !('response' in error) ?
        (error.message.startsWith('Uso:') ? error.message : 'Comprueba el archivo, las entradas y el proyecto.') :
        'Comprueba los permisos y los recursos.');
    process.exitCode = 1;
  });
}
