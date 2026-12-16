# Kanidm and OpenBao OIDC extension

This extension manages Kanidm groups and OAuth2 clients through the Kanidm v1
HTTP API. It also adds `configure_kanidm_oidc` to the existing
`@evrardjp/openbao-configurator` type. The extension source belongs in
Swamp-ext. Behavior instances that use it belong in the consumer repository,
such as swamp-lab.

Configure a Kanidm API token in a Swamp vault. Use an API token for a service
account that has the required group and OAuth2 administration access. Do not
put the token in model files or source control. The OAuth2 client secret output
is marked sensitive so Swamp stores it in its vault.

```yaml
type: '@jamesakeech/kanidm'
globalArguments:
  baseUrl: https://auth.example.com
  apiToken: '${{ vault.get("default", "kanidm-api-token") }}'
```

Call `ensure_group` before `ensure_oauth2_client`. The OAuth2 method accepts
redirect URIs, group scope mappings, and the public origin. Its secret can then
be passed to the OpenBao extension method through Swamp data expressions.
`groups_name` is requested by OpenBao and must be on the Kanidm client's
`scopes`.

Run `configure_kanidm_oidc` against an OpenBao model. The method requires
`token`, `discoveryUrl`, `clientId`, `clientSecret`, and at least one
`redirectUris` value. Named `policies` must already exist; this method does
not create them.

```sh
swamp model method run openbao configure_kanidm_oidc \
  --input 'token=${{ vault.get("default", "openbao-token") }}' \
  --input discoveryUrl=https://auth.example.com/oauth2/openid/openbao \
  --input clientId=openbao \
  --input 'clientSecret=${{ data.latest("kanidm-openbao", "oauth2Credential").attributes.clientSecret }}' \
  --input 'redirectUris=["https://example.com/ui/vault/auth/oidc/oidc/callback"]'
```

The OpenBao extension method configures the OIDC auth mount, discovery client,
role, callback URIs, group claim, and policy names. Review the arguments and
policy assignments before running against a live instance.

The API requests are implemented here. No Kanidm or OpenBao CLI wrapper is
used. Validate this extension with `swamp extension fmt kanidm/manifest.yaml
--check` before publishing it.
