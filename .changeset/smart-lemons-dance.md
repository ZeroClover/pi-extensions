---
"@zeroclover/pi-web-access": patch
---

Reuses a Pi provider's key, headers and base URL even when Pi lists no chat model for it, such as a models.json provider with only decision or image models on Pi 1.11, or one whose catalog could not be loaded. /web-access now says why an entry is skipped when its provider is unknown, instead of showing it as ready.
