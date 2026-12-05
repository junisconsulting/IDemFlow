# Connect more tenants

One IDemFlow instance manages several tenants, and **each connected tenant needs its
own app registration in that tenant** — there is no multi-tenant app and no stored
credential; the admin signs in to each tenant interactively.

For every tenant you add:

1. **Register IDemFlow there** (Application Administrator in *that* tenant). Run the setup
   script against it with `-ConnectedTenant`, that tenant's `-TenantId` and the same
   `-RedirectUri` as in the home tenant:

   ```powershell
   pwsh -File scripts/Initialize-IdemFlowApp.ps1 -TenantId <tenant-id> -ConnectedTenant `
        -RedirectUri https://idemflow.example.com
   ```

2. **Grant admin consent in that tenant**, for IDemFlow only: *App registrations →
   IDemFlow → API permissions → Grant admin consent*.
3. **Add it in IDemFlow:** *Tenants → Add tenant* — tenant id, display name, cloud, and
   the client id the script printed.
4. **Switch to it** with the tenant switcher in the header and sign in when prompted.
   Additional tenants sign in through a popup, not a redirect.

**Done when** the tenant switcher shows the new tenant and its pages load after the
sign-in.

<details>
<summary>What <code>-ConnectedTenant</code> does and does not create</summary>

It creates or updates only the IDemFlow registration and its enterprise application, and
asks only for `Application.ReadWrite.All`, so Application Administrator is enough there.
It creates no Self-Service registration, no groups and no role assignments, and leaves
*Assignment required?* as it is: the instance and its data live in the home tenant.
Without `-ConnectedTenant` the script would create the Self-Service registration and the
two groups in that tenant too. `-RequireAssignment` together with `-ConnectedTenant` is
refused. `-Owner` works there too, but names accounts of that tenant, not the home tenant's, and adds
`Directory.Read.All` to the sign-in ([owners are T0](access.md#owners-are-t0)).

</details>

Adding, changing and removing tenants is instance configuration, so it needs IDemFlow
Admin, like Settings. The **tenant switcher** and the tenant list need IDemFlow
Operator; without it the switcher offers only the home tenant and says why.
