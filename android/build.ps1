param(
    [string]$Sdk = $env:ANDROID_HOME,
    [string]$Jdk = $env:JAVA_HOME,
    [string]$BuildTools = '36.1.0',
    [string]$WebDir,
    [switch]$DebugWebView
)

$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot
$buildRoot = Join-Path $PSScriptRoot '.build'
$work = Join-Path $buildRoot ([guid]::NewGuid().ToString('N'))
$signing = Join-Path $PSScriptRoot '.signing'
$dist = Join-Path $project 'dist'

if (!$Sdk) { $Sdk = $env:ANDROID_SDK_ROOT }
if (!$Sdk) { $Sdk = Join-Path $env:USERPROFILE 'AppData/Local/Android/Sdk' }
if (!$Jdk) {
    $compiler = Get-Command javac.exe -ErrorAction SilentlyContinue
    if ($compiler) { $Jdk = Split-Path (Split-Path $compiler.Source) }
}
if (!$Jdk) {
    $studio = Join-Path $env:ProgramFiles 'Android/Android Studio/jbr'
    if (Test-Path -LiteralPath "$studio/bin/javac.exe" -PathType Leaf) { $Jdk = $studio }
}
if (!$Jdk) { throw 'Configura JAVA_HOME o pasa -Jdk con la ruta de un JDK 17 o posterior.' }

$tools = Join-Path $Sdk "build-tools/$BuildTools"
$platform = Join-Path $Sdk 'platforms/android-36/android.jar'
$java = Join-Path $Jdk 'bin/java.exe'
$javac = Join-Path $Jdk 'bin/javac.exe'
$jar = Join-Path $Jdk 'bin/jar.exe'
$keytool = Join-Path $Jdk 'bin/keytool.exe'
$aapt2 = Join-Path $tools 'aapt2.exe'
$zipalign = Join-Path $tools 'zipalign.exe'
$apksigner = Join-Path $tools 'lib/apksigner.jar'
$d8 = Join-Path $tools 'lib/d8.jar'
foreach ($required in @($platform, $java, $javac, $jar, $keytool, $aapt2, $zipalign, $apksigner, $d8)) {
    if (!(Test-Path -LiteralPath $required -PathType Leaf)) { throw "Falta la herramienta $required" }
}

function Invoke-PliegoTool([string]$Tool, [string[]]$ToolArgs) {
    & $Tool @ToolArgs
    if ($LASTEXITCODE -ne 0) { throw "Error al ejecutar $Tool (código $LASTEXITCODE)." }
}

if (!$WebDir) {
    Push-Location -LiteralPath $project
    try { Invoke-PliegoTool 'npm.cmd' @('run', 'build:android') }
    finally { Pop-Location }
    $WebDir = Join-Path $buildRoot 'www'
}
$WebDir = (Resolve-Path -LiteralPath $WebDir).Path
if (!(Test-Path -LiteralPath "$WebDir/index.html" -PathType Leaf)) {
    throw "No se encontró index.html en $WebDir"
}
New-Item -ItemType Directory -Force -Path "$work/classes","$work/dex",$signing,$dist | Out-Null
try {
    Copy-Item -LiteralPath $WebDir -Destination "$work/assets" -Recurse
    Copy-Item -LiteralPath "$PSScriptRoot/src/pliego-native.js" -Destination "$work/assets/pliego-native.js"
    $indexFile = "$work/assets/index.html"
    $index = [IO.File]::ReadAllText($indexFile)
    if (!$index.Contains('<head>')) { throw 'Falta el encabezado HTML de la aplicación.' }
    $index = $index.Replace('<head>', '<head><script src="/pliego-native.js"></script>')
    [IO.File]::WriteAllText($indexFile, $index, [Text.UTF8Encoding]::new($false))

    Invoke-PliegoTool $aapt2 @('compile', '--dir', "$PSScriptRoot/res", '-o', "$work/res.zip")
    Invoke-PliegoTool $aapt2 @('link', '-I', $platform, '--manifest', "$PSScriptRoot/AndroidManifest.xml",
        '-o', "$work/linked.apk", "$work/res.zip")
    $sources = @(Get-ChildItem -LiteralPath "$PSScriptRoot/src" -Filter '*.java' -File | ForEach-Object FullName)
    $debugEnabled = if ($DebugWebView) { 'true' } else { 'false' }
    $flags = "package io.github.jceronch1.pliego; final class BuildFlags { static final boolean INSPECT = $debugEnabled; }"
    [IO.File]::WriteAllText("$work/BuildFlags.java", $flags, [Text.UTF8Encoding]::new($false))
    $sources += "$work/BuildFlags.java"
    Invoke-PliegoTool $javac (@('--release', '8', '-encoding', 'UTF-8', '-cp', $platform, '-d', "$work/classes") + $sources)
    Invoke-PliegoTool $jar @('cf', "$work/classes.jar", '-C', "$work/classes", '.')
    Invoke-PliegoTool $java @('-cp', $d8, 'com.android.tools.r8.D8', '--release', '--min-api', '26',
        '--lib', $platform, '--output', "$work/dex", "$work/classes.jar")
    Invoke-PliegoTool $jar @('uf', "$work/linked.apk", '-C', $work, 'assets', '-C', "$work/dex", 'classes.dex')
    Invoke-PliegoTool $zipalign @('-f', '4', "$work/linked.apk", "$work/aligned.apk")

    $key = Join-Path $signing 'pliego.p12'
    $passwordFile = Join-Path $signing 'password.txt'
    if (!(Test-Path -LiteralPath $key)) {
        if (Test-Path -LiteralPath $passwordFile) {
            throw 'Existe la contraseña pero falta la clave de firma. Recupera la copia privada antes de continuar.'
        }
        $env:PLIEGO_APK_PASSWORD = [guid]::NewGuid().ToString('N')
        Invoke-PliegoTool $keytool @('-genkeypair', '-storetype', 'PKCS12', '-keystore', "$work/pliego.p12",
            '-alias', 'pliego', '-storepass:env', 'PLIEGO_APK_PASSWORD', '-keyalg', 'RSA',
            '-keysize', '3072', '-validity', '10000', '-dname', 'CN=Pliego')
        [IO.File]::WriteAllText($passwordFile, $env:PLIEGO_APK_PASSWORD, [Text.Encoding]::ASCII)
        Move-Item -LiteralPath "$work/pliego.p12" -Destination $key
    } else {
        $env:PLIEGO_APK_PASSWORD = [IO.File]::ReadAllText($passwordFile).Trim()
    }
    $filename = if ($DebugWebView) { 'Pliego-debug.apk' } else { 'Pliego.apk' }
    $artifact = Join-Path $work $filename
    Invoke-PliegoTool $java @('-jar', $apksigner, 'sign', '--ks', $key, '--ks-key-alias', 'pliego',
        '--ks-pass', 'env:PLIEGO_APK_PASSWORD', '--out', $artifact, "$work/aligned.apk")
    Invoke-PliegoTool $java @('-jar', $apksigner, 'verify', '--verbose', '--print-certs', $artifact)
    Invoke-PliegoTool $zipalign @('-c', '4', $artifact)
    Copy-Item -LiteralPath $artifact -Destination $dist -Force
    Write-Host "APK firmada y alineada en $dist/$filename"
} finally {
    Remove-Item Env:PLIEGO_APK_PASSWORD -ErrorAction SilentlyContinue
    $resolvedWork = (Resolve-Path -LiteralPath $work).Path
    $resolvedRoot = (Resolve-Path -LiteralPath $buildRoot).Path
    if ((Split-Path -Parent $resolvedWork) -eq $resolvedRoot -and (Split-Path -Leaf $resolvedWork) -match '^[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $resolvedWork -Recurse -Force
    }
}
