[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$raizPrueba = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$javac = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/javac' } else { 'javac' }
$java = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/java' } else { 'java' }
$salidaPrueba = Join-Path $raizPrueba 'android\build\pruebas-nube'
New-Item -ItemType Directory -Force -Path $salidaPrueba | Out-Null
$fuentesPrueba=@('SeguridadNube.java','PoliticaCacheImagenes.java','ControlPrecargaImagenes.java') | ForEach-Object { Join-Path $raizPrueba ('android\app\src\main\java\app\creatorhub\red\' + $_) }
$fuentesPrueba+=Join-Path $raizPrueba 'android\pruebas\PruebaSeguridadNube.java'
# El compilador de Android genera estos campos en BuildConfig. El ensayo de javac usa la misma política.
$politica = Get-Content (Join-Path $raizPrueba 'hub/creatorhub/origen-servicio.json') -Raw | ConvertFrom-Json
$origen = if ($env:CUTGC_WEB_ORIGIN) { $env:CUTGC_WEB_ORIGIN } else { $politica.historico }
if ($origen.Length -gt 261 -or $origen -cnotmatch ("\A(?:" + $politica.patron + ")\z")) { throw 'CUTGC_WEB_ORIGIN inválido' }
$buildConfig = Join-Path $salidaPrueba 'BuildConfig.java'
[IO.File]::WriteAllText($buildConfig, "package app.creatorhub; public final class BuildConfig { public static final String ORIGEN_SERVICIO = `"$origen`"; public static final String ORIGEN_HISTORICO = `"$($politica.historico)`"; }")
$fuentesPrueba += $buildConfig
& $javac --release 17 -encoding UTF-8 -d $salidaPrueba @fuentesPrueba
if ($LASTEXITCODE -ne 0) { throw 'No se compilaron las pruebas nativas.' }
& $java -cp $salidaPrueba PruebaSeguridadNube
if ($LASTEXITCODE -ne 0) { throw 'Falló una comprobación del canal nativo.' }
