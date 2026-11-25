# Compila una sola interfaz para los dos paquetes instalables.
[CmdletBinding()]
param([switch]$Online)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'comun.ps1')
. (Join-Path $PSScriptRoot 'comun_empaquetado.ps1')
$raiz = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$ui = Join-Path $raiz 'ui'
NodeModulesAlDia $ui
Push-Location -LiteralPath $ui
try {
    Ejecutar (Join-Path $script:NodeDir 'npm.cmd') @('run', 'build')
} finally { Pop-Location }
& (Join-Path $PSScriptRoot 'build_windows.ps1') -SinUI
& (Join-Path $PSScriptRoot 'build_android.ps1') -SinUI -Online:$Online
$version = (Get-Content -LiteralPath (Join-Path $raiz 'version.json') -Raw | ConvertFrom-Json).version
Ejecutar 'python' @((Join-Path $PSScriptRoot 'verificar_apps.py'), (Join-Path $ui 'dist'),
    (Join-Path $raiz "dist/CreatorHub-$version-windows.zip"), (Join-Path $raiz "dist/CreatorHub-$version.apk"))
