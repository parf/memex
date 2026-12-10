# Themes

Memex supports three theme modes, available in your **Account menu** (top-right user chip) under **Theme**:

- **Auto** (default) — follows your operating system's Light or Dark preference and updates live if you switch OS appearance.
- **Light** — always renders the light theme.
- **Dark** — always renders the dark theme.

## How it is remembered

- Your choice is saved in the `mx_theme` browser cookie.
- **Light** and **Dark** are rendered directly by the server on `<html data-bs-theme="light|dark">`, so there is no flash on page load and no JavaScript is required.
- **Auto** uses a tiny blocking script (`/assets/theme.js`) before first paint — plus the `Sec-CH-Prefers-Color-Scheme` browser hint when available — to apply your OS theme immediately without flashing.
- Switching themes in the menu updates the page immediately when JavaScript is enabled and also works via standard form submission without JavaScript.
