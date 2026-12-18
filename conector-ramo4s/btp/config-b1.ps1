# Liga o Service Layer do B1 (https://solucoes.ramo.com.br:444/b1s/v2) no Conector RAMO4S.
# Rode na pasta conector-ramo4s:
#   powershell -ExecutionPolicy Bypass -File btp\config-b1.ps1
# A senha é digitada escondida e vai direto para o BTP (cf set-env).
$ErrorActionPreference = 'Stop'
$App = 'conector-ramo4s'
Set-Location (Split-Path $PSScriptRoot -Parent)

cf target | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host 'Faça login antes: cf login --sso -a https://api.cf.us10-001.hana.ondemand.com' -ForegroundColor Yellow; exit 1 }

$db = Read-Host 'Base da empresa no B1 (CompanyDB)'
$user = Read-Host 'Usuário do B1'
$s = Read-Host -AsSecureString "Senha de $user no B1"
$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
try { $pw = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }

cf set-env $App RAMO_B1_COMPANYDB $db | Out-Null
cf set-env $App RAMO_B1_USER $user | Out-Null
cf set-env $App RAMO_B1_PASSWORD $pw | Out-Null
Write-Host 'Variáveis do B1 definidas. Enviando a nova versão do conector...' -ForegroundColor Cyan
cf push
if ($LASTEXITCODE -ne 0) { throw 'cf push falhou. Veja: cf logs conector-ramo4s --recent' }
Write-Host 'Pronto. No extrator, use o perfil RAMO_B1 no Cadastro do projeto.' -ForegroundColor Green
