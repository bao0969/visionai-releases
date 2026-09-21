param(
  [ValidateRange(1, 1440)]
  [int]$DurationMinutes = 240,
  [ValidateRange(1, 300)]
  [int]$IntervalSeconds = 10,
  [string]$OutputPath = "soak-metrics.csv"
)

$resolvedOutput = [System.IO.Path]::GetFullPath($OutputPath)
$outputDirectory = [System.IO.Path]::GetDirectoryName($resolvedOutput)
if (-not [string]::IsNullOrWhiteSpace($outputDirectory)) {
  New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
}

$deadline = [DateTimeOffset]::UtcNow.AddMinutes($DurationMinutes)
$first = $true
while ([DateTimeOffset]::UtcNow -lt $deadline) {
  $electron = @(Get-Process -Name electron -ErrorAction SilentlyContinue)
  $ffmpeg = @(Get-Process -Name ffmpeg -ErrorAction SilentlyContinue)
  $row = [PSCustomObject]@{
    timestamp_utc = [DateTimeOffset]::UtcNow.ToString('o')
    electron_processes = $electron.Count
    ffmpeg_processes = $ffmpeg.Count
    electron_working_set_bytes = [long](($electron | Measure-Object -Property WorkingSet64 -Sum).Sum)
    ffmpeg_working_set_bytes = [long](($ffmpeg | Measure-Object -Property WorkingSet64 -Sum).Sum)
    electron_cpu_seconds = [double](($electron | Measure-Object -Property CPU -Sum).Sum)
    ffmpeg_cpu_seconds = [double](($ffmpeg | Measure-Object -Property CPU -Sum).Sum)
  }
  $row | Export-Csv -LiteralPath $resolvedOutput -NoTypeInformation -Append:(-not $first)
  $first = $false
  Start-Sleep -Seconds $IntervalSeconds
}

Write-Output $resolvedOutput
