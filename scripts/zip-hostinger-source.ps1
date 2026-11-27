param(
  [string]$Source = "dist\hostinger-source",
  [string]$Destination = "dist\PintoFruta_Hostinger_Source_20261124_maintenance_mode_standard.zip"
)

Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression
$sourceRoot = (Resolve-Path -LiteralPath $Source).Path
$destinationPath = [IO.Path]::GetFullPath($Destination)
$destinationDirectory = Split-Path -Parent $destinationPath
[IO.Directory]::CreateDirectory($destinationDirectory) | Out-Null

$fileStream = [IO.File]::Open($destinationPath, [IO.FileMode]::Create, [IO.FileAccess]::Write, [IO.FileShare]::None)
$archive = New-Object System.IO.Compression.ZipArchive($fileStream, [System.IO.Compression.ZipArchiveMode]::Create)

try {
  Get-ChildItem -LiteralPath $sourceRoot -Recurse -File | ForEach-Object {
    $relative = $_.FullName.Substring($sourceRoot.Length).TrimStart('\', '/') -replace '\\', '/'
    $entry = $archive.CreateEntry("hostinger-source/$relative", [IO.Compression.CompressionLevel]::Optimal)
    $input = [IO.File]::OpenRead($_.FullName)
    $output = $entry.Open()
    try { $input.CopyTo($output) } finally { $output.Dispose(); $input.Dispose() }
  }
} finally {
  $archive.Dispose()
  $fileStream.Dispose()
}

Get-Item -LiteralPath $destinationPath | Select-Object FullName, Length, LastWriteTime
