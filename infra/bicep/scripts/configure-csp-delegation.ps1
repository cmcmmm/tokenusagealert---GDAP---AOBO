#requires -Version 7.0
#requires -Modules PartnerCenter, Az.Accounts, Az.KeyVault
[CmdletBinding()]
param(
    [Parameter(Mandatory)][guid] $PartnerTenantId,
    [Parameter(Mandatory)][guid] $ApplicationId,
    [Parameter(Mandatory)][guid] $HostTenantId,
    [Parameter(Mandatory)][guid] $SubscriptionId,
    [Parameter(Mandatory)][string] $ResourceGroup,
    [Parameter(Mandatory)][ValidatePattern('^tua-sam-[a-z0-9]{13}$')][string] $VaultName
)

$ErrorActionPreference = 'Stop'
if ($PartnerTenantId -eq $HostTenantId) { throw 'Expected separate partner and hosting tenants.' }
Write-Host 'B: sign in to the trusted Azure hosting subscription.'
Disable-AzContextAutosave -Scope Process | Out-Null
$context = (Connect-AzAccount -Tenant $HostTenantId -Subscription $SubscriptionId -Scope Process).Context
if ($context.Tenant.Id -ne $HostTenantId.ToString() -or $context.Subscription.Id -ne $SubscriptionId.ToString()) {
    throw 'Unexpected hosting tenant or subscription.'
}
$vault = Get-AzKeyVault -VaultName $VaultName -ResourceGroupName $ResourceGroup -DefaultProfile $context
if ($vault.ResourceId -ne "/subscriptions/$SubscriptionId/resourceGroups/$ResourceGroup/providers/Microsoft.KeyVault/vaults/$VaultName") {
    throw 'Unexpected vault. Check the deployment output.'
}

$secret = Read-Host 'A: enter the CSP collector application secret VALUE (not a user password)' -AsSecureString
try {
    $credential = [pscredential]::new($ApplicationId.ToString(), $secret)
    Write-Host 'A: sign in with the approved partner operator and complete MFA.'
    $grant = New-PartnerAccessToken -ApplicationId $ApplicationId.ToString() -Tenant $PartnerTenantId.ToString() `
        -Credential $credential -ServicePrincipal -UseAuthorizationCode `
        -Scopes 'https://api.partnercenter.microsoft.com/user_impersonation'
    if ([string]::IsNullOrWhiteSpace($grant.RefreshToken)) { throw 'No delegated refresh token returned.' }
    $value = @{
        tenantId = $PartnerTenantId.ToString()
        clientId = $ApplicationId.ToString()
        clientSecret = $credential.GetNetworkCredential().Password
        refreshToken = $grant.RefreshToken
    } | ConvertTo-Json -Compress | ConvertTo-SecureString -AsPlainText -Force
    Set-AzKeyVaultSecret -DefaultProfile $context -VaultName $VaultName -Name 'csp-sam' `
        -SecretValue $value -Expires (Get-Date).ToUniversalTime().AddDays(60) | Out-Null
    Write-Host 'Saved csp-sam. Schedule renewal before 60 days and verify CSP synchronization.'
} finally {
    $grant = $null
    $credential = $null
    $secret.Dispose()
    if ($value) { $value.Dispose() }
}
