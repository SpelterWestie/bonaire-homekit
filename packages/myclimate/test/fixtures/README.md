# Fixtures

Sanitised protocol documents (IPs are TEST-NET 192.0.2.x). These start as the examples in
`docs/PROTOCOL.md`; prompt 02 replaces and extends them with documents captured from the real
module, one file per message type, plus whole-session transcripts.

Captured from the real module (29 Nov 2026, firmware 1.2.3; IP and serial replaced):

| File | From |
|---|---|
| `discovery-response.xml` | `captures/logs/2026-11-29T00-45-28Z-discover.log` |
| `installation-two-zone.xml` | `captures/logs/2026-11-29T01-04-29Z-discover.log` |
| `getzoneinfo-per-zone.xml` | `captures/logs/2026-11-29T01-04-29Z-discover.log` |
| `push-after-command.xml` | `captures/logs/2026-11-29T01-33-11Z-set.log` |
| `postzoneinfo-ack.xml` | matches `captures/logs/2026-11-29T01-33-11Z-set.log` exactly |

The other files are shapes reported by the community, not yet seen on the real module.
