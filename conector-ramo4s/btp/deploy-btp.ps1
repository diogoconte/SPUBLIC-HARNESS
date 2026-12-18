# Publica o Conector RAMO4S no SAP BTP (Cloud Foundry, us10-001, space R4S).
# Rode na pasta conector-ramo4s:
#   powershell -ExecutionPolicy Bypass -File btp\deploy-btp.ps1
# As senhas são digitadas aqui, escondidas, e vão direto para o BTP (cf set-env).
$ErrorActionPreference = 'Stop'
$App = 'conector-ramo4s'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Ask-Secret($prompt) {
  $s = Read-Host -AsSecureString $prompt
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}
function New-Secret { $b = New-Object byte[] 48; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join '' }
function Set-Env($name, $value) { if ($value) { cf set-env $App $name $value | Out-Null; Write-Host "  $name definido" } }

Write-Host "1/4 Login no BTP (use --sso se sua conta entra pelo SSO)" -ForegroundColor Cyan
cf login -a https://api.cf.us10-001.hana.ondemand.com -o "Ramo Sistemas Digitais Ltda_s4hanaramo-i5at3ab1" -s R4S
if ($LASTEXITCODE -ne 0) { throw 'Login no BTP falhou.' }

Write-Host "2/4 Enviando o app (sem iniciar)" -ForegroundColor Cyan
cf push --no-start
if ($LASTEXITCODE -ne 0) { throw 'cf push falhou.' }

Write-Host "3/4 Segredos" -ForegroundColor Cyan
$existing = (cf env $App) -join "`n"
if ($existing -notmatch 'OAUTH_SECRET') { Set-Env 'OAUTH_SECRET' (New-Secret) } else { Write-Host '  OAUTH_SECRET já existe (mantido)' }
if ($existing -notmatch 'CONNECTOR_TOKEN') { $tok = New-Secret; Set-Env 'CONNECTOR_TOKEN' $tok; Write-Host "  Token da tela própria (guarde): $tok" -ForegroundColor Yellow }
Set-Env 'R4S_USER_DJO' (Ask-Secret 'Senha que você vai usar para entrar no conector (usuario djo, min. 10 caracteres)')
Write-Host '  Usuários de comunicação do tenant my404561 (Enter em branco pula):'
foreach ($p in 'PRODUTOS','PARCEIROS','AUX') {
  $u = Read-Host "  Usuário de comunicação $p"
  if ($u) { Set-Env "MY404561_${p}_USER" $u; Set-Env "MY404561_${p}_PASSWORD" (Ask-Secret "  Senha de $u") }
}

Write-Host "4/4 Iniciando" -ForegroundColor Cyan
cf start $App
if ($LASTEXITCODE -ne 0) { throw 'cf start falhou. Veja: cf logs conector-ramo4s --recent' }
Write-Host ''
Write-Host 'Pronto. Confira: https://r4s-conector-ramo4s.cfapps.us10-001.hana.ondemand.com/health' -ForegroundColor Green
Write-Host 'No claude.ai: Configurações > Conectores > Adicionar conector personalizado'
Write-Host '  Nome: Conector RAMO4S'
Write-Host '  URL:  https://r4s-conector-ramo4s.cfapps.us10-001.hana.ondemand.com/mcp'
