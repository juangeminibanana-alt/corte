"""Prueba los APK de desarrollo en un AVD API 35 temporal con KVM. Solo requiere la biblioteca estándar."""
import argparse
import os
import re
import socket
import subprocess
import tempfile
import time
import xml.etree.ElementTree as ET
from contextlib import suppress
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
IMAGEN = 'system-images;android-35;google_apis;x86_64'
DEV = 'app.creatorhub.dev'
QA = 'app.creatorhub.qa'


def modo_acceso_visible(xml):
    """Reconoce el selector o la contingencia en el WebView de CUTGC antes de iniciar una autorización."""
    portada = 'Tu estudio de creación'
    variantes = {
        'Continuar con Google': ('selector', 'Inicia sesión para abrir tus videos, prendas y pedidos en tu espacio privado.'),
        'Continuar con Google en el navegador': (
            'navegador', 'En el navegador, entra con Google en el sitio oficial de CUTGC, aprueba este dispositivo y vuelve a la app.'),
    }
    def nodos_visibles(raiz):
        return [n for n in raiz.iter('node') if n.get('package') == DEV and n.get('visible-to-user') != 'false']

    def etiquetas(nodos):
        return {n.get(campo, '').strip() for n in nodos for campo in ('text', 'content-desc')}

    for vista in nodos_visibles(ET.fromstring(xml)):
        if vista.get('class') != 'android.webkit.WebView':
            continue
        visibles = nodos_visibles(vista)
        textos = etiquetas(visibles)
        if portada not in textos:
            continue
        for boton in visibles:
            if boton.get('class') != 'android.widget.Button' or boton.get('clickable') != 'true' or boton.get('enabled') != 'true':
                continue
            limites = re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', boton.get('bounds', ''))
            if not limites:
                continue
            x1, y1, x2, y2 = map(int, limites.groups())
            if x2 <= x1 or y2 <= y1:
                continue
            for nombre in etiquetas(nodos_visibles(boton)):
                if nombre in variantes:
                    modo, descripcion = variantes[nombre]
                    if descripcion in textos:
                        return modo
    return None


def resultado_instrumentacion(texto):
    campos = {}
    lineas = texto.splitlines()
    fin = [s for s in lineas if s.startswith('INSTRUMENTATION_CODE:')]
    if fin != ['INSTRUMENTATION_CODE: -1']:
        return {}
    for linea in lineas:
        if linea.startswith(('INSTRUMENTATION_FAILED:', 'INSTRUMENTATION_ABORTED:')):
            return {}
        if linea.startswith('INSTRUMENTATION_RESULT: '):
            clave, _, valor = linea.removeprefix('INSTRUMENTATION_RESULT: ').partition('=')
            if clave in campos or clave in ('fallo', 'shortMsg', 'longMsg'):
                return {}
            campos[clave] = valor
    return campos


def instrumentacion_correcta(texto):
    campos = resultado_instrumentacion(texto)
    controles = campos.get('native_checks', '')
    return (controles.startswith('PASS:') and 'PKCE de navegador con restauracion' in controles
            and campos.get('production_data_touched') == 'false')


def recuperacion_correcta(texto):
    campos = resultado_instrumentacion(texto)
    return (campos.get('resultado') == 'Panel, restauración, destino de diagnóstico y reintento comprobados'
            and campos.get('modo_acceso_apk') in ('navegador', 'selector', 'hub local')
            and campos.get('origen') in ('Callback simulado, sin caída del proceso', 'La Activity ya mostraba el estado de recuperación')
            and campos.get('reintento') in ('Nueva WebView', 'Siguiente pérdida contenida'))


def acceso(adb, salida):
    actividad = adb('shell', 'am', 'start', '-W', '-n', f'{DEV}/app.creatorhub.MainActivity')
    (salida / 'actividad.txt').write_bytes(actividad)
    ruta = '/data/local/tmp/cutgc-acceso.xml'
    fin = time.monotonic() + 150
    while time.monotonic() < fin:
        try:
            adb('shell', 'rm', '-f', ruta)
            adb('shell', 'uiautomator', 'dump', ruta, timeout=18)
            xml = adb('exec-out', 'cat', ruta)
            (salida / 'pantalla.xml').write_bytes(xml)
            modo = modo_acceso_visible(xml)
            if modo:
                (salida / 'modo-acceso.txt').write_text(modo + '\n')
                (salida / 'acceso.png').write_bytes(adb('exec-out', 'screencap', '-p'))
                return
        except (ET.ParseError, subprocess.SubprocessError):
            pass
        time.sleep(1)
    raise RuntimeError('El WebView del APK dev no mostró la portada de acceso con el botón de Google correspondiente al selector o al navegador habilitado.')


def pruebas(adb, salida):
    def instalar(modulo, ruta):
        adb('install', '-t', str(RAIZ / 'android' / modulo / 'build/outputs/apk' / ruta), timeout=120)

    fallos = []
    try:
        instalar('app', 'debug/app-debug.apk')
        acceso(adb, salida)
    except (RuntimeError, subprocess.SubprocessError) as error:
        fallos.append(str(error))

    suites = [
        ('qa-nube', 'debug/qa-nube-debug.apk', f'{QA}/{QA}.PruebasNube',
         'instrumentacion.txt', instrumentacion_correcta, 240),
        ('app', 'androidTest/debug/app-debug-androidTest.apk', f'{DEV}.test/{QA}.PruebaRecuperacion',
         'recuperacion.txt', recuperacion_correcta, 360),
    ]
    for modulo, apk, componente, nombre, comprobar, limite in suites:
        ruta = salida / nombre
        with ruta.open('wb') as registro:
            try:
                instalar(modulo, apk)
                if componente.startswith(DEV + '.test/'):
                    adb('shell', 'am', 'force-stop', DEV)
                adb('shell', 'am', 'instrument', '-w', componente, log=registro, timeout=limite)
            except subprocess.SubprocessError as error:
                fallos.append(f'{componente}: {error}')
        texto = ruta.read_text(errors='replace')
        print(texto, flush=True)
        if not comprobar(texto):
            fallos.append(f'Android no confirmó todos los resultados esperados de {componente}. Véase {nombre}.')
    if fallos:
        raise RuntimeError('\n'.join(fallos))


def ejecutar(sdk, salida, temporal):
    entorno = {**os.environ, 'ANDROID_AVD_HOME': str(temporal)}
    nombre = 'cutgc_revision'
    emulador = sdk / 'emulator/emulator'
    subprocess.run([emulador, '-accel-check'], check=True, timeout=20)
    subprocess.run([sdk / 'cmdline-tools/latest/bin/avdmanager', 'create', 'avd', '-n', nombre,
                    '-k', IMAGEN, '-d', 'pixel_5'], env=entorno, input=b'no\n', check=True, timeout=120)
    with socket.socket(socket.AF_UNIX) as aviso, (salida / 'emulador.txt').open('wb') as registro:
        puerto = str(temporal / 'consola')
        aviso.bind(puerto)
        aviso.listen(1)
        aviso.settimeout(60)
        proceso = subprocess.Popen([emulador, '-avd', nombre, '-no-window', '-no-snapshot', '-no-audio',
                                    '-no-boot-anim', '-gpu', 'swiftshader', '-accel', 'on',
                                    '-report-console', 'unix:' + puerto], env=entorno, stdout=registro, stderr=subprocess.STDOUT)
        try:
            with aviso.accept()[0] as conexion:
                conexion.settimeout(10)
                with conexion.makefile('rb') as mensaje:
                    serial = 'emulator-' + str(int(mensaje.read(16).strip(b'\x00\t\r\n ')))

            def adb(*args, timeout=30, log=None):
                r = subprocess.run([sdk / 'platform-tools/adb', '-s', serial, *args], check=True,
                                   stdout=log or subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
                return r.stdout

            try:
                adb('wait-for-device', timeout=180)
                fin = time.monotonic() + 480
                while time.monotonic() < fin:
                    try:
                        completo = adb('shell', 'getprop', 'sys.boot_completed', timeout=8).strip()
                        usuario = adb('shell', 'am', 'get-started-user-state', '0', timeout=8).strip()
                        if completo == b'1' and usuario == b'RUNNING_UNLOCKED':
                            (salida / 'arranque.txt').write_text(f'{serial} API 35\nsys.boot_completed=1\nuser 0=RUNNING_UNLOCKED\n')
                            break
                    except subprocess.SubprocessError:
                        pass
                    time.sleep(2)
                else:
                    raise RuntimeError('Android no completó el arranque y el desbloqueo del usuario 0.')
                adb('shell', 'wm', 'dismiss-keyguard')
                adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable')
                adb('shell', 'svc', 'wifi', 'disable')
                if adb('shell', 'settings', 'get', 'global', 'airplane_mode_on').strip() != b'1':
                    raise RuntimeError('No se confirmó el modo avión del emulador.')
                pruebas(adb, salida)
            finally:
                for nombre_archivo, orden in [('ultima-pantalla.png', ('exec-out', 'screencap', '-p')),
                                               ('logcat.txt', ('logcat', '-d', '-t', '4000'))]:
                    with suppress(subprocess.SubprocessError):
                        (salida / nombre_archivo).write_bytes(adb(*orden, timeout=12))
        finally:
            proceso.terminate()
            try:
                proceso.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proceso.kill()
                proceso.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('salida', type=Path, help='Directorio nuevo para las evidencias')
    salida = parser.parse_args().salida
    salida.mkdir(parents=True, exist_ok=False)
    sdk = Path(os.environ['ANDROID_HOME'])
    with tempfile.TemporaryDirectory(prefix='cutgc-avd-', dir='/tmp') as temporal:
        ejecutar(sdk, salida, Path(temporal))
    print(f'Acceso e instrumentación confirmados. Evidencia en {salida}.')


if __name__ == '__main__':
    main()
