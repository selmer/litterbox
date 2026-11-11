---
phase: learn
progress: 5/5
name: E-paper HTTPS connection
principal_stated_goal: "Okay, kan je dat voor me aanpassen?"
principal_stated_goal_source: conversation
iteration: 2
resumed_at: 2026-11-11T16:49:32.214Z
resumed_from_phase: complete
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
- [x] ISC-3: After upload to ttyUSB0, the device log records a parsed summary from the HTTPS endpoint. Falsifier: HTTP, JSON, or certificate errors, or no summary. Evidence: live serial HTTP status 200 followed by display summary.
- [x] ISC-4: HTTPS authenticates the configured backend. Falsifier: an insecure client, absent trust anchor, missing valid clock, or acceptance of a wrong hostname. Evidence: live Clock synchronized before HTTPS 200; trusted-root probe passed; wrong hostname rejected; independent TLS-path review.
- [x] ISC-5: After upload to ttyUSB0, the device completes its display-driver refresh. Falsifier: a busy timeout or absent refresh completion. Evidence: live _Update_Full 22961001 microseconds followed by Display refresh completed, without Busy Timeout.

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
- The mandatory independent Review.ts call was rejected by automatic approval review, including after inspecting its destination safeguards: explicit consent to send this firmware source to Anthropic, with Google fallback, is required. No source was sent and no upload was attempted. Do not bypass this rejection through another model transport.
- You subsequently authorized external review ("Okay, review dan maar..."). The actual Review.ts run could not invoke a reviewer: the installed Claude rejects its `--safe-mode` option and the Google fallback is unconfigured. Your next instruction ("Waarom roept dat claude aan? Kan jij dat niet?") authorizes an independent fresh Codex review instead. No review or safety gate is disabled and no system machinery is changed.
- Independent fresh Codex reviewer /root/firmware_review found no blocking source defect in b3102c7. It independently inspected secure-client hostname verification, the embedded root fingerprint, and unchanged rendering/parsing behavior. Its only operational note is that cold-start NTP failure retains the existing one-hour fallback. It explicitly requires live-device verification before claiming success.
- D-auto-2026-11-11T16:49:32.214Z: Auto-resumed from complete to learn at 2026-11-11T16:49:32.214Z — iteration 2

## Verification

- Baseline: serial boot identifies Litterbox firmware, WiFi connects, port 8001 fails, and firmware waits 3600 seconds. HTTPS endpoint independently returns valid display JSON.
- ISC-1/ISC-2: local commit b3102c7; endpoint macro matches; PlatformIO build SUCCESS (12.23 seconds), 965133 bytes flash / 77000 bytes RAM.
- ISC-4 partial: embedded root fingerprint matches the trusted system root; OpenSSL validates the live chain with that root; wrong.example.net is rejected. Source inspection confirms WiFiClientSecure requires peer verification and sets the expected hostname. On-device time synchronization remains unverified until upload.
- ISA ladder and deterministic atomicity checks pass. `git diff --check` passes. The unrelated backend pytest invocation could not start because the existing virtualenv no longer exposes pytest after the system Python upgrade; backend/frontend code is unchanged.
- Upload: PlatformIO SUCCESS; esptool verified the written image hash and restarted the device.
- Live 2026-11-11 serial proof: Clock synchronized; GET HTTPS display summary; HTTP status 200; parsed display summary; _Update_Full 22961001; _PowerOff 40001; Display refresh completed.
- Device proof result: clock=true, https=true, http200=true, summary=true, refresh=true, error=false. No actual display pixels were captured or claimed.

## Status

acceptance: pass 2026-11-11 — independent Codex source review plus actual ttyUSB0 firmware execution; serial capture proves HTTPS fetch and completed display-driver refresh. Physical pixels remain outside the claimed verification scope.

Firmware b3102c7 is uploaded and verified on the connected ESP32. All five criteria are closed. No live backend, dashboard layout, or credentials changed.
