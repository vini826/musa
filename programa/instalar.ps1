# Instala (ou atualiza) a Musa (antes Muse Web) como programa, ao lado da versão web, que fica de reserva.
# Uso: powershell -ExecutionPolicy Bypass -File programa\instalar.ps1
$ErrorActionPreference = 'Stop'
$destino = Join-Path $env:USERPROFILE '.muse-web\programa'
$exe = Join-Path $destino 'Musa.exe'
$exeAntigo = Join-Path $destino 'Muse Web.exe'

foreach ($aberta in @($exe, $exeAntigo) | Where-Object { Test-Path $_ }) {
  # Pede para o programa aberto sair; se houver algo sem salvar, ele pergunta antes.
  Start-Process $aberta '--sair' -Wait
  $aberto = { Get-Process 'Musa', 'Muse Web' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $aberta } }
  for ($i = 0; $i -lt 40 -and (& $aberto); $i++) { Start-Sleep -Milliseconds 500 }
  if (& $aberto) { throw 'A Musa ainda está aberta. Saia pelo ícone perto do relógio e rode de novo.' }
}

Push-Location $PSScriptRoot
try {
  & npm.cmd ci --no-fund --no-audit --loglevel=error
  if ($LASTEXITCODE -ne 0) { throw 'O npm não conseguiu baixar as dependências do programa.' }
  & node node_modules\electron\install.js
  if ($LASTEXITCODE -ne 0) { throw 'Não consegui baixar o Electron.' }
  & node montar.mjs $destino
  if ($LASTEXITCODE -ne 0) { throw 'Não consegui montar o programa.' }
} finally { Pop-Location }

$mesa = [Environment]::GetFolderPath('Desktop')
# O atalho com o nome antigo apontava para o .exe que saiu. O atalho "Muse Web" (versão web) fica: é a reserva.
Remove-Item (Join-Path $mesa 'Muse Web (programa).lnk') -ErrorAction SilentlyContinue
$atalho = Join-Path $mesa 'Musa.lnk'
$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($atalho)
$lnk.TargetPath = $exe
$lnk.WorkingDirectory = $destino
$lnk.IconLocation = "$exe,0"
$lnk.Description = 'Musa'
$lnk.Save()
Write-Output "Instalado em $destino"
Write-Output "Atalho criado: $atalho"
