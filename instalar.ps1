# Instala (ou atualiza) o Muse Web na pasta do usuário e cria o atalho na área de trabalho.
# Uso: powershell -ExecutionPolicy Bypass -File instalar.ps1
$ErrorActionPreference = 'Stop'
$destino = Join-Path $env:USERPROFILE '.muse-web\app'
New-Item -ItemType Directory -Force $destino | Out-Null

$arquivos = 'server.mjs', 'chave.mjs', 'muse.mjs', 'projects.mjs', 'workspace.mjs', 'voice.mjs', 'checar-aprovacao.mjs', 'package.json',
  'package-lock.json', 'README.md', 'Muse Web.cmd', 'instalar.ps1', 'voltar-versao.mjs', 'public', 'recursos', 'mcp'
if ($PSScriptRoot -ne $destino) {
  foreach ($nome in $arquivos) { Copy-Item (Join-Path $PSScriptRoot $nome) $destino -Recurse -Force }
  # De onde veio esta cópia: a oficina (mudar o programa pelo Muse) parte daí.
  @{ pasta = $PSScriptRoot; quando = (Get-Date).ToString('o') } | ConvertTo-Json |
    Set-Content (Join-Path $destino 'origem.json') -Encoding UTF8
}

Push-Location $destino
try {
  & npm.cmd ci --no-fund --no-audit --loglevel=error
  if ($LASTEXITCODE -ne 0) { throw 'O npm não conseguiu instalar o SDK do Muse.' }
} finally { Pop-Location }

$atalho = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Muse Web.lnk'
$lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($atalho)
$lnk.TargetPath = Join-Path $destino 'Muse Web.cmd'
$lnk.WorkingDirectory = $destino
$lnk.IconLocation = (Join-Path $destino 'public\icon.ico') + ',0'
$lnk.Description = 'Interface web para o Muse Code'
$lnk.WindowStyle = 7
$lnk.Save()
Write-Output "Instalado em $destino"
Write-Output "Atalho criado: $atalho"
