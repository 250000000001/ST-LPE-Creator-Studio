# ST-LPE-Creator-Studio

ST-LPE-Creator-Studio is a companion SillyTavern extension for building character-card requests through a focused **Card Making** workspace. It lets you choose the exact card sections you want, add custom direction, save a compiled request, and optionally ask the connected AI to review and improve it.

The extension is designed to work alongside [Lapis Philosophorum Engine (LPE)](https://github.com/250000000001/ST-LapisPhilosophorumEngine). When the LPE sidebar is present, the `✦ Card Making` button is added directly to its quick rail. Without LPE, the extension provides its own compact sidebar launcher.

## Features

- **`✦ Card Making` sidebar tab** with clear toggles for:
  - world and premise
  - characters
  - rules and mechanics
  - opening scene
  - interactive UI
  - status tracker
- **Card title and custom notes** fields.
- **Submit flow** that compiles only active selections and saves the request in SillyTavern extension settings.
- **Optional AI Review & Improvement pop-up** where you can:
  - confirm the active sections included in the request
  - choose one or more improvement focuses
  - add review-specific notes
  - queue the AI review, finish without review, or dismiss it cleanly
- **Theme integration** using scoped `.lpe-creator-*` styles with Magnum Opus-style frosted glass tokens, narrow-viewport support, keyboard focus states, and reduced-motion support.
- **Inert text preview** that updates as you type and is written via `textContent` only. Markup, macros, and scripts stay literal; control and bidi characters are neutralized. No iframe sandbox is needed.
- **Static dependency checks** (no execution or network): section dependencies, `{{char}}`/`{{scenario}}` macros without matching sections, script-like content, and external URLs. `checkManifestDependencies` checks v2 manifest `requires`/`conflicts` (`*`, exact, `^` ranges).
- **Portable JSON export** (`lpe-creator-studio.card-request` v1): deterministic sorted keys, check summary, and an FNV-1a checksum. `parsePortableJson` verifies and restores it.
- **Fixture replay** (`replayFixture`) runs recorded drafts through the real workflow with an offline review stub. Fixtures live in `test/fixtures/`.
- **Offline tests** that do not require a running SillyTavern instance.

## Installation

1. In SillyTavern, open **Extensions → Install Extension**.
2. Enter the repository URL:

   ```text
   https://github.com/250000000001/ST-LPE-Creator-Studio
   ```

3. Enable **LPE Creator Studio** under **Extensions**.
4. Reload SillyTavern if the `✦ Card Making` sidebar button does not appear immediately.

### Manual installation

Place this folder inside SillyTavern's third-party extensions directory:

```text
SillyTavern/public/scripts/extensions/third-party/ST-LPE-Creator-Studio
```

The extension requires no build step and has no npm runtime dependencies.

## Compatibility

- **SillyTavern:** Uses the standard `SillyTavern.getContext()` extension API and `extensionSettings`.
- **Lapis Philosophorum Engine:** Optional. If `#lpe_rail .lpe-rail-nav` exists, Card Making joins the LPE rail. Otherwise, a standalone Creator Studio rail is created.
- **AI review:** Uses SillyTavern's quiet-generation facility when available. Submitting and saving a request works without an AI connection; queueing a review requires a configured chat-completion backend.
- Browsers need modern support for CSS `color-mix()`, `backdrop-filter`, and `:has()`.

## Card Making workflow

1. Open **Card Making** from the sidebar.
2. Toggle the sections that should appear in the card and add a title or custom notes.
3. Select **Submit Card Request**.
4. The compiled request is saved immediately and the **AI Review & Improvement** dialog opens.
5. Choose improvement focuses and optional notes, then:
   - **Queue AI Review** sends the review payload to the configured AI.
   - **Finish Without Review** closes the dialog without sending anything.
   - **Skip Review**, **×**, or **Escape** dismisses the dialog while preserving the saved request.

Saved requests are kept in `extensionSettings.lpe_creator_studio`, with the latest 20 submissions retained.

## Development and testing

Run the test suite from this repository:

```bash
node --test test/*.test.mjs
```

The current suite covers sidebar integration, tab selections, submission compilation, review pop-up behavior, review payloads, dismissal paths, error handling, CSS tokens, and responsive styling.

No local server or live SillyTavern instance is required for the test suite. Never use SillyTavern's personal port `8000` for testing.

## Privacy

The extension itself does not transmit telemetry. Card selections and review notes are stored in SillyTavern settings and are only sent when you explicitly queue an AI review through SillyTavern's configured generation backend. Never commit API keys, tokens, or `.env` files.

## License

Original source code and documentation in this repository are licensed under **Creative Commons Attribution-NonCommercial 4.0 International (CC BY-NC 4.0)**. See [`LICENSE`](LICENSE).
