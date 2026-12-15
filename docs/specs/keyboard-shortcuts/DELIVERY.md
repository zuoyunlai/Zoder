# Keyboard Shortcuts — Delivery Note (T019)

Branch: `feat/external-backend` @ `127479a`
Date: 2026-12-29

---

## a. `browserAcceleratorKeys: false`

- **Location**: `apps/desktop/src-tauri/tauri.conf.json` (set by T007)
- **Meaning**: Disables Tauri's built-in browser accelerator key handling so that all keyboard events reach the application's own dispatcher (`ShortcutProvider`).
- **Reason**: By default, Tauri intercepts certain key combinations (e.g. Ctrl+T for new tab) as browser actions, preventing the app from receiving those keys for custom shortcuts. Disabling this ensures all key events are handled uniformly by the application.
- **Verification**: T007 verified each default combination reaches the dispatcher; T018 e2e covers core scenarios.

---

## b. WebView2 Reserved Key Combos

WebView2 (the Edge-based engine on Windows) reserves the following key combinations. The application cannot intercept them:

| Combo             | WebView2 Behavior           | App Impact                                                                                          |
|-------------------|-----------------------------|-----------------------------------------------------------------------------------------------------|
| `Ctrl+P`          | Print                       | Cannot be used as a shortcut                                                    |
| `Ctrl+F`          | Find (WebView2 built-in)    | Conflicts with `chat.find`; after T008 migration, ChatPane declares `chat` scope and WebView2 find does not trigger (verified) |
| `Ctrl+Plus/Minus/0` | Zoom                      | Cannot be used as shortcuts                                                     |
| `F12`             | Developer Tools             | Cannot be used as a shortcut                                                    |
| `Ctrl+Shift+I`    | Developer Tools             | Cannot be used as a shortcut                                                    |

**Mitigation**: The default binding table (`defaults.ts`) avoids these combos. If a user maps a custom shortcut to a reserved combo, WebView2 will intercept it and the app will not respond (expected behavior).

---

## c. IME / Keyboard Layout Manual Verification Matrix

IME and non-standard keyboard layouts can affect key event normalization. The following is a manual verification checklist. Results are to be filled in by the user on the real desktop application (Playwright e2e cannot simulate IME).

| IME / Layout          | Test Scenario                        | Expected                                | Actual   | Notes |
|-----------------------|--------------------------------------|-----------------------------------------|----------|-------|
| Chinese Pinyin (MS)   | Ctrl+K to open command palette       | Palette opens, input focused            | [待填]   |       |
| Chinese Pinyin (MS)   | Record new shortcut (Ctrl+Shift+X)   | Recording succeeds, shows Ctrl+Shift+X  | [待填]   |       |
| Japanese Romaji       | Ctrl+N to create new session         | New session created                     | [待填]   |       |
| Korean Dubeolsik      | Ctrl+, to open settings              | Settings open                           | [待填]   |       |
| German QWERTZ         | Ctrl+Z (undo)                        | Not bound, not intercepted              | [待填]   |       |
| French AZERTY         | Ctrl+A (select all)                  | Not bound, not intercepted              | [待填]   |       |

**Note**: This matrix requires manual verification on the real desktop application. Results to be filled in by the user and then archived.
