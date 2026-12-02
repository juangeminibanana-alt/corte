"""Ventana WinForms de sólo visualización. El documento público no recibe la API ni las cookies de CUTGC."""
from __future__ import annotations

import logging
import re
from collections.abc import Callable
from typing import Any
from urllib.parse import urlsplit

_log = logging.getLogger('creatorhub.plataforma.visor_publicacion')
_RUTA = re.compile(r'/(?:@[A-Za-z0-9._]{1,64}/video|share/video)/([0-9]{1,22})/?')


def url_publicacion(identificador: Any, url: Any, *, redireccion: bool = False) -> str | None:
    """Acepta sólo el ID y la publicación de TikTok coincidentes. Una redirección puede añadir parámetros."""
    if not isinstance(identificador, str) or not re.fullmatch(r'[0-9]{1,22}', identificador):
        return None
    if not isinstance(url, str) or len(url) > 4096 or any(ord(c) < 33 for c in url):
        return None
    if url == f'https://www.tiktok.com/player/v1/{identificador}':
        return url
    try:
        partes = urlsplit(url)
    except ValueError:
        return None
    if partes.scheme != 'https' or partes.netloc.lower() not in ('tiktok.com', 'www.tiktok.com'):
        return None
    if not redireccion and (partes.query or partes.fragment):
        return None
    ruta = _RUTA.fullmatch(partes.path)
    if not ruta or ruta.group(1) != identificador:
        return None
    return 'https://www.tiktok.com' + partes.path.rstrip('/')


def url_reproductor(identificador: str) -> str:
    return f'https://www.tiktok.com/player/v1/{identificador}?autoplay=1'


def destino_reproduccion(identificador: str, canonica: str) -> str:
    """Windows reproduce la página publicada si se conoce el autor, o el player oficial por ID."""
    return canonica if urlsplit(canonica).path.startswith('/@') else url_reproductor(identificador)


def navegacion_permitida(identificador: str, uri: str) -> bool:
    return uri == url_reproductor(identificador) or url_publicacion(identificador, uri, redireccion=True) is not None


class VisorPublicacion:
    """Una ventana auxiliar por shell. Todas sus operaciones se hacen en el hilo WinForms."""
    def __init__(self, perfil: str, abrir_externo: Callable[[str], None]) -> None:
        self._perfil = perfil
        self._abrir_externo = abrir_externo
        self._ventana: Any = None
        self._url = ''

    def abrir(self, padre: Any, identificador: str, publicacion: str) -> bool:
        url = url_publicacion(identificador, publicacion)
        if not url or padre is None or padre.IsDisposed:
            return False
        if self._ventana is not None and not self._ventana.IsDisposed:
            if self._url == url:
                self._ventana.Show()
                self._ventana.Activate()
                return True
            self._ventana.Close()
        try:
            self._crear(padre, identificador, url)
        except Exception as exc:  # noqa: BLE001 - WebView2 y WinForms también pueden fallar en inicialización.
            _log.warning('El visor nativo no pudo abrirse (%s)', type(exc).__name__)
            if self._ventana is not None and not self._ventana.IsDisposed:
                self._ventana.Close()
            self._abrir_externo(url)
        return True

    def _crear(self, padre: Any, identificador: str, url: str) -> None:
        # Los ensamblados del runtime ya están cargados por el shell. Sólo se instancia el control Microsoft,
        # nunca una ventana de pywebview ni un EdgeChrome con su inyección de Javascript.
        from Microsoft.Web.WebView2.Core import CoreWebView2PermissionState
        from Microsoft.Web.WebView2.WinForms import (
            CoreWebView2CreationProperties,
            WebView2,
        )
        from System.Drawing import Size
        from System.Windows.Forms import (
            Button,
            DockStyle,
            Form,
            FormStartPosition,
            Keys,
            Label,
            Panel,
            Screen,
        )

        form = Form()
        self._ventana, self._url = form, url
        form.Text = 'TikTok · CUTGC'
        form.Icon = padre.Icon
        form.StartPosition = FormStartPosition.CenterParent
        area = Screen.FromControl(padre).WorkingArea
        form.Size = Size(min(840, area.Width), min(880, area.Height))
        form.MinimumSize = Size(360, 320)
        form.KeyPreview = True
        barra = Panel()
        barra.Dock, barra.Height = DockStyle.Top, 43
        estado = Label()
        estado.Dock, estado.Text = DockStyle.Fill, 'Cargando publicación de TikTok…'
        navegador = Button()
        navegador.Dock, navegador.Width, navegador.Text = DockStyle.Right, 157, 'Abrir en navegador'
        cerrar = Button()
        cerrar.Dock, cerrar.Width, cerrar.Text = DockStyle.Right, 80, 'Cerrar'
        barra.Controls.Add(estado)
        barra.Controls.Add(cerrar)
        barra.Controls.Add(navegador)
        visor = WebView2()
        opciones = CoreWebView2CreationProperties()
        opciones.UserDataFolder = self._perfil
        opciones.IsInPrivateModeEnabled = True
        visor.CreationProperties = opciones
        visor.Dock = DockStyle.Fill
        form.Controls.Add(visor)
        form.Controls.Add(barra)

        def externo(*_args: Any) -> None:
            try:
                self._abrir_externo(url)
            except OSError:
                estado.Text = 'No se pudo abrir el navegador.'

        def cerrar_formulario(*_args: Any) -> None:
            form.Close()

        def cerrado(*_args: Any) -> None:
            if self._ventana is form:
                self._ventana, self._url = None, ''

        def tecla(_control: Any, evento: Any) -> None:
            if evento.KeyCode == Keys.Escape:
                evento.Handled = True
                form.Close()

        def inicializado(_control: Any, evento: Any) -> None:
            if form.IsDisposed:
                return
            try:
                if not evento.IsSuccess:
                    raise RuntimeError('WebView2 no se inicializó')
                core = visor.CoreWebView2
                core.Settings.AreHostObjectsAllowed = False
                core.Settings.IsWebMessageEnabled = False
                core.Settings.AreDevToolsEnabled = False
                core.NewWindowRequested += lambda _c, e: setattr(e, 'Handled', True)
                core.PermissionRequested += lambda _c, e: setattr(e, 'State', CoreWebView2PermissionState.Deny)
                core.DownloadStarting += lambda _c, e: setattr(e, 'Cancel', True)
                core.NavigationStarting += lambda _c, e: setattr(
                    e, 'Cancel', not navegacion_permitida(identificador, str(e.Uri)))
                core.NavigationCompleted += terminado
                core.Navigate(destino_reproduccion(identificador, url))
            except Exception as exc:  # noqa: BLE001 - nunca navegar sin las restricciones del control.
                _log.warning('No se pudo preparar el visor aislado (%s)', type(exc).__name__)
                estado.Text = 'WebView2 no está disponible.'
                externo()

        def terminado(_control: Any, evento: Any) -> None:
            if not form.IsDisposed:
                if evento.IsSuccess and int(evento.HttpStatusCode) < 400:
                    estado.Text = 'Publicación de TikTok'
                elif str(evento.WebErrorStatus) != 'OperationCanceled':
                    estado.Text = 'No se pudo cargar. Abre la publicación en el navegador.'

        visor.CoreWebView2InitializationCompleted += inicializado
        form.FormClosed += cerrado
        form.KeyDown += tecla
        cerrar.Click += cerrar_formulario
        navegador.Click += externo
        form.Show(padre)
        visor.EnsureCoreWebView2Async(None)
