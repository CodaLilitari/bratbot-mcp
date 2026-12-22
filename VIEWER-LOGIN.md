# Remember Home Assistant viewer access on Windows

Browser consent is temporary by default. The panel can reuse access in memory for up to ten minutes between views. When it releases a temporary sign-in, it asks Home Assistant to revoke the grant.

## Opt in

Finish [Home Assistant setup](WINDOWS.md) first. Use a dedicated, trusted instance at `http://127.0.0.1:18123`. Only enable remembered access on a Windows account you trust. A Home Assistant grant carries the permissions of the account that approved it.

From the project folder, run the following command and complete the local browser prompt if shown.

```powershell
node .\viewer-login.mjs remember
```

The page opens in the default browser. To use another one on the same PC, add `--print` and open the address it shows. That address works once, for six minutes.

The viewer checks that the four enabled Live View entities share one device and integration entry, then reads the status sensor before saving a new grant. The command leaves the camera and robot controls alone. A result of `remembered` means enrollment succeeded. A result of `refreshed` means the viewer reused an existing grant.

An MCP host with nobody at the PC needs this. Start its server with `--saved-only` and a missing grant is reported at once instead of opening a browser page. See [Use Bratbot from Claude](CLAUDE-DESKTOP.md).

Windows protects the refresh grant and its original client ID with current-user DPAPI in `%LOCALAPPDATA%\BratbotMCP\viewer.dpapi`. Software running as the same Windows user could decrypt it. Keep the file private. The ECOVACS owner sign-in and the Live View PIN are managed separately.

## Verify or forget

Run this check to refresh access and read status without opening a browser or starting a stream.

```powershell
node .\viewer-login.mjs check
```

An outage or registry mismatch blocks access and preserves the saved grant. If Home Assistant explicitly rejects the grant as invalid, the viewer removes it. A subsequent regular sign-in stays temporary unless you run `remember` again.

To sign out, stop active views and close the panel and MCP clients first. Then run the following command.

```powershell
node .\viewer-login.mjs forget
```

| Result | Meaning |
| --- | --- |
| `revoked` | The local grant was removed and Home Assistant accepted the revocation request. |
| `absent` | No saved viewer grant was found on this Windows account. |
| `removed_locally` | The local grant was removed but revocation was unconfirmed. The command exits with code 3. Review sessions in your Home Assistant profile and revoke the viewer session there. |

Forgetting the viewer leaves the saved ECOVACS owner sign-in and Home Assistant integration settings intact.
