# Changelog

## 0.1.0-beta.7 - 2026-12-22

- The dictation pill goes back to the simpler orange glow design. It shows the Loqui mark and moving bars while listening, then a small circle with an orange glow while it transcribes and cleans up. The Agent uses the same design in violet, and the pill follows your light or dark theme.
- The pill no longer shows a clock, a Stop button, stage names or live words. Click the pill to stop recording. To see your words as you speak, turn on Live Transcription Preview in Settings.
- Screen readers still hear what the pill is doing and where your words are sent. Point at the pill to see the destination when no panel is open.
- Dictating while the Agent panel is open no longer mixes up the two requests. The pill describes the Agent's own settings, and a lost microphone no longer hides the Agent's glow or a meeting's Stop button.
- With Live Transcription Preview off, the dictation timing test in Settings can no longer measure when the first words appear.
- This beta uses the existing Loqui profile.

## 0.1.0-beta.6 - 2026-12-17

- Choose a ChatGPT model by name in setup or Settings. For dictation cleanup, go to Language Models → Dictation Cleanup → Cloud Providers, choose ChatGPT (Codex), then open Model. Loqui asks Codex for the models available to your signed-in account when you first open the list or refresh it.
- Search Settings for ChatGPT, Codex, or the task you want to configure. Prompt Studio opens directly from search. Expand the signed-in account row to check usage or run CLI diagnostics.
- Review cloud changes with Apply and Discard always in reach, including in smaller windows. OpenRouter now offers model search during setup.
- This beta uses the existing Loqui profile. If you're updating from beta.4, it also includes the local model recommendations, Codex diagnostics, and dictation improvements described in the beta.5 notes.

## 0.1.0-beta.5 - 2026-12-16

- If Codex works in your terminal but Loqui cannot find it, open the ChatGPT connection panel. Run CLI diagnostics, copy a report without personal paths or account details, or choose the installed Codex CLI. Loqui remembers your choice and still verifies the official release before connecting.
- Loqui recommends local models based on your hardware, language and task. New speech downloads include Whisper Turbo Q5_0, Parakeet Ultra, Qwen3-ASR 0.6B and Cohere Transcribe 2 Nano. New text models include Muesli 2B v12 for English dictation cleanup, LFM2.5 2.6B and Gemma 4 12B IT QAT.
- Multilingual Whisper setup keeps automatic language detection on. Translation and History retries skip English-only cleanup when the source language is unknown or set to another language.
- Dictation shows when transcription and cleanup are running. Settings adds a ten-second microphone check and optional timing diagnostics. Fixed a bug that could prevent local cleanup from reaching the model.
- Review dictations alongside your notes, turn a dictation into a private note, quote a meeting transcript and preview search results before opening them.
- Updated Electron to 45.6.1 and improved archive extraction for speech and speaker identification models.

Publication requires microphone, shortcut, paste and meeting-capture checks on the draft installers and beta.4 to beta.5 update checks on macOS and Linux. See docs/RELEASING.md and docs/VERIFICATION.md.

## 0.1.0-beta.4 - 2026-12-04

- On macOS, every local engine (the local model, whisper-server, the Parakeet servers and Qdrant) runs in a sandbox with no network access and talks to Loqui over a private Unix socket instead of a network port. Loqui checks each sandbox before the engine starts, says so when an engine has to run without it, and can refuse that with `LOQUI_ENGINE_SANDBOX=required`.
- Each macOS engine is signed with only the entitlements it needs, and the Metal engines ship as their own bundles with a private shader cache.
- Provider keys stay in Loqui's memory and are no longer passed to the processes it starts.
- Meeting notes can be used as Chat context; menus and dialogs animate; window and top-bar fixes.
- Lower memory use, less startup work and lighter SQLite use.
- Windows and Intel Mac builds are removed; Linux x86_64 and Apple Silicon macOS remain.
- In-app diarization model downloads are checked against their pinned SHA-256.
- Dependency updates, including Electron 45.5.0.
- In-app updates read only published releases, so a release still waiting as a draft no longer stops update checks.

Publication waits for real microphone, shortcut, paste, and meeting-capture checks and beta-to-beta updates from 0.1.0-beta.2, run on this draft's own installers. See docs/RELEASING.md and docs/VERIFICATION.md.

## 0.1.0-beta.3 - 2026-10-30

- The locality indicator is now one solid ring for every destination; its colour alone says this device, your own server, or a provider. The dotted and dashed rings, the orbit animation, and the provider badge are gone.

Publication waits for real microphone, shortcut, paste, and meeting-capture checks and beta-to-beta updates from 0.1.0-beta.2, run on this draft's own installers. See docs/RELEASING.md and docs/VERIFICATION.md.

## 0.1.0-beta.2 - 2026-10-28

- UI design foundations: updated color, typography, motion, and button styles; reusable audio level bars and provider locality indicators.
- Refined sidebar, meeting notifications, note controls, hotkey input, and dictation panel styling.
- UI/UX overhaul: an accessibility and keyboard sweep; explicit local and remote route readiness, with saved keys held in the main process and removable with Undo; cancelling dictation keeps the recording in memory briefly for Undo; guided, resumable onboarding; workspace notes, chat sources, and a Home overview; and The Table, a Labs-only canvas view of a Space.
- Local Parakeet speech servers listen only on this device's loopback address.
- Dependency updates, including Electron 44.5.0 and Vite 8.3.5.

Publication waits for real microphone, shortcut, paste, and meeting-capture checks and the first beta-to-beta updates, run on this draft's own installers. See docs/RELEASING.md and docs/VERIFICATION.md.

## 0.1.0-beta.1 - 2026-10-07

First Loqui beta, based on OpenWhispr's MIT-licensed desktop application.

- Fresh, isolated Loqui identity and provisional orange/fuchsia branding.
- Local dictation, notes, meetings, conversations, history, and search.
- Guided onboarding for first dictation, optional cleanup, readiness checks, and repeatable browser previews.
- Independent speech and text providers, direct API keys, local GGUF models, and Codex subscription text generation.
- Removed hosted OpenWhispr account, billing, sharing, synchronization, and analytics services.
- Lucide interface icons, pinned runtime downloads, hosted platform checks, and reviewed signed release drafts.
- Optional automatic updates with explicit restart and active-work protection.

Linux hardware checks gate publication of this beta. As the first beta, it is exempt from beta-to-beta update tests, which start with 0.1.0-beta.2. See docs/RELEASING.md and docs/VERIFICATION.md.
