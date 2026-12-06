# Giky catalog review for Fleur-compatible MCP clients

The package launches the existing local catalog reviewer for [Giky API](https://gikyapi.com/) using npx and stdio. It reads two user-selected absolute paths to saved catalog JSON, with a 2 MiB limit per file. The tools inspect one model's saved fee rules and compare the same model between the snapshots. Amounts, per-input-image fees, exact conditions and available data stay separate.

Configure GIKY_REVIEW_CURRENT and GIKY_REVIEW_PREVIOUS with those two local paths. To try it without real data, use the included synthetic previous.json and current.json examples. Inspect synthetic-product-demo or compare that same slug. The synthetic rate changes from 0.250000 to 0.280000 USD per second, with a separate input-image fee change. Current pricing and catalog acquisition are described in the [Giky API docs](https://gikyapi.com/docs/).

The local reviewer has no account key, network access, media generation or writing tool. The npx installer obtains the published package and pinned dependencies before the tool runs. Compatibility testing exercises that packaged npx launch and the native MCP STDIO SDK. Fleur Desktop's graphical installation flow has not been exercised.
