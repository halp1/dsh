# DSH UI patches

Small UI corrections shared by the local web UI, remote browsers, mobile views, and the mini window.

## Composer pricing

Hides the billing plugin's peak/off-peak and turn/session pricing capsule, including its optional toolbar position. The billing dashboard, chat input, and other composer dock controls are unchanged.

The mini-window plugin already hides its own composer footer, but that rule is scoped to the mini window. Billing also stores its display preference separately for each browser origin. This plugin instead injects a stylesheet into the shared web shell, so the patch applies before client rendering without changing anyone's local storage or requiring a client bundle rebuild.

## Cursor stats

Hides the Cursor integration plugin's composer dock rows: the checkpoint and compaction status, the routing and quota pills, and the local context estimate. The plugin offers no setting for these. The Cursor usage page under Settings is unchanged.

## Fira Code

Makes [Fira Code](https://github.com/tonsky/FiraCode) the code font for inline code, fenced code blocks, and every other surface that uses the shell's code font. The font file ships with the plugin and the host serves it at `/ui-patches/fonts/fira-code-6.2.woff2`, so remote and mobile browsers render it without a local install.

The patch only replaces the built-in default stack. A font entered under Settings > General > Code font still takes precedence.

Fira Code is licensed under the SIL Open Font License 1.1, see [assets/FiraCode-OFL.txt](assets/FiraCode-OFL.txt).

## Mobile Enter

On phones and tablets, the return key inserts a line break in the composer instead of sending. Send with the Send button. Desktop keeps Enter to send and Shift+Enter for a line break.

The shell submits on plain Enter on every device. On mobile, a head script stops plain Enter from reaching the composer's keydown handlers but keeps the key's default action. The browser then emits `insertParagraph`, which the plain-text editor already turns into a line break. Enter still picks a highlighted slash or `@` suggestion, and IME composition and modified chords are left alone. The device test matches the shell's own mobile check.

## Idle animations

Limits endless animations such as spinners, shimmer text, and pulses, including those from other plugins. They otherwise repaint at the display's full refresh rate for as long as they are on screen.

- **Unfocused or hidden window:** they freeze, and resume on focus. The frozen frame still shows which sessions are running.
- **Focused window with no input for 30 seconds:** they advance 8 times a second until the next pointer, key, or scroll input.

Animations that end, such as fades, are left alone. Streaming text still repaints as it arrives.

## Settings order

Lists every plugin page in Settings alphabetically by its label, after the built-in Account, General, Models, Built-in plugins, and Agent presets pages. Those keep their shipped order. Each plugin otherwise picks its own position number, so the list had no visible order. The order follows the active language.

A small client module wraps the slot registry's `entries` for `settings.section` only and returns copies with new positions. Registrations and page contents are unchanged.

## Desktop header

In the macOS app, moves the DeepSeek Harness wordmark up beside the traffic lights and hides the New Session button. The wordmark shrinks to fit a narrow sidebar. Browsers and phones keep the shipped header. Start a session with the New Session shortcut, or with the button on a workspace row.

The CSS matches the `_topStrip`, `_logoRow`, `_brandIdentity`, and `_newSessionRow` class suffixes, so check it after DSH updates.

## Install

```sh
dsh plugin --profile web add file:/Users/halp/code/dsh/plugins/ui-patches
```

Restart DSH after installing or changing the plugin, then refresh each open browser. No build step is required.

To turn a patch off, disable the plugin or set this profile override:

```yaml
- id: ui-patches
  config:
    hideComposerPricing: false
    hideCursorStats: false
    firaCode: false
    mobileEnterNewline: false
    pauseIdleAnimations: false
    sortSettingsSections: false
    compactDesktopHeader: false
```

## Test

```sh
pnpm install
pnpm test
```
