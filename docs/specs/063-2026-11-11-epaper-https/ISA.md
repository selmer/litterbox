---
phase: climbing
progress: 2/5
name: E-paper HTTPS connection
principal_stated_goal: "Okay, kan je dat voor me aanpassen?"
principal_stated_goal_source: conversation
---

# E-paper HTTPS connection

## Ideal State

### L3 · One sentence

The connected ESP32 retrieves its display data through the working HTTPS backend and completes its existing e-paper refresh with certificate validation enabled.

### L2 · Summary

Restore the existing display through the backend address you supplied.

- Use the working HTTPS endpoint.
- Validate the server certificate and hostname.
- Preserve the existing dashboard and refresh interval.
- Verify the running firmware on the connected ESP32.

### L1 · Full articulation

The connected display resumes retrieving the existing summary over HTTPS, using the domain you supplied. The change preserves the dashboard layout and backend contract, establishes a valid clock and trusted certificate chain, and is checked by compiling and running the actual firmware. Physical appearance is not claimed without a pixel capture.

## Vision

The display resumes its existing dashboard without changes to the backend or layout, using the domain you identified instead of the unreachable direct port.

## Problem

The running firmware requests an unreachable HTTP endpoint on port 8001 and then waits one hour. The domain's HTTPS `/display/summary` endpoint returned HTTP 200 with the existing JSON contract during this session; HTTP redirects to HTTPS.

## Scope

Only the ESP32 connection, its local endpoint configuration, and associated firmware documentation are in scope. Layout, backend behavior, credentials, publishing, and unrelated application code remain outside this change.

## Criteria

- [x] ISC-1: The local endpoint is `https://litterbox.local.vanalten.net/display/summary`. Falsifier: the configured URL differs. Evidence: endpoint macro read-back.
- [x] ISC-2: The firmware compiles for the existing esp32dev PlatformIO environment. Falsifier: a nonzero build result. Evidence: PlatformIO SUCCESS, 965133 bytes flash, 77000 bytes RAM.
- [ ] ISC-3: After upload to ttyUSB0, the device log records a parsed summary from the HTTPS endpoint. Falsifier: HTTP, JSON, or certificate errors, or no summary.
- [ ] ISC-4: HTTPS authenticates the configured backend. Falsifier: an insecure client, absent trust anchor, missing valid clock, or acceptance of a wrong hostname.
- [ ] ISC-5: After upload to ttyUSB0, the device completes its display-driver refresh. Falsifier: a busy timeout or absent refresh completion.

## Anti-criteria

- Do not disable certificate verification, expose WiFi credentials, alter the dashboard layout, or change the live backend.
- Do not equate a completed driver call with observed pixels on the physical panel.

## Test Strategy

| ISC | Verifier | Probe | Pass condition |
|---|---|---|---|
| ISC-1 | bash | Read back the DISPLAY_SUMMARY_URL macro in the ignored config.h. | Configured HTTPS endpoint matches. |
| ISC-2 | bash | PlatformIO `run --environment esp32dev` from firmware/epaper-display. | Build exits zero. |
| ISC-3 | bash | Capture the real ttyUSB0 boot log at 115200 after upload. | HTTPS 200 followed by a parsed summary. |
| ISC-4 | bash | Inspect the secure-client path; OpenSSL verify the live chain using the embedded root, then repeat with wrong.example.net. | No insecure TLS bypass; correct hostname passes; wrong hostname fails; real device synchronizes time before TLS. |
| ISC-5 | bash | Capture the real ttyUSB0 boot log at 115200 after upload. | Display refresh completed, without Busy Timeout. |

## Decisions

- Tier 2, inline: one firmware connection fix with live-device verification. No new project or changed product direction; your request accepts the HTTPS target already discussed.
- The existing Python 3.14 PlatformIO environment is launched by Python 3.15 after a system upgrade. Supplying its existing site-packages path makes the installed PlatformIO 6.1.19 runnable without modifying the environment.
- The server currently chains through Let's Encrypt YE1 / Root YE / ISRG Root X2 to ISRG Root X1. The trust anchor will come from the machine's trusted CA store, not from an unverified server-provided root.
- Actual physical pixels cannot currently be captured by an available tool. Acceptance covers the real firmware's fetch and display-driver completion; no visual-success claim is made.

## Verification

- Baseline: serial boot identifies Litterbox firmware, WiFi connects, port 8001 fails, and firmware waits 3600 seconds. HTTPS endpoint independently returns valid display JSON.

## Status

Implementation and live-device verification pending.
