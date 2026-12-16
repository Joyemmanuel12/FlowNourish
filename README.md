# FlowNourish

A mobile-first app that tracks your menstrual cycle and symptoms and gives period nutrition guidance. It installs as a Progressive Web App (PWA). This build covers the Phase 1 (MVP) scope of `FlowNourish_PRD.pdf`, plus a few Phase 2 and 3 features.

## Run it

- **Quickest:** double-click `index.html`. Everything works, but offline mode and installing it as an app don't.
- **Full PWA (offline mode and "Install app"):**
  ```powershell
  powershell -ExecutionPolicy Bypass -File serve.ps1
  ```
  Then open http://localhost:8080. On a phone, deploy the folder to any static HTTPS host, such as GitHub Pages or Netlify.

There's no build step and there are no dependencies.

## Tests

```powershell
powershell -ExecutionPolicy Bypass -File tests\run.ps1
```

The runner starts the local server if it isn't running, then opens both test pages in headless Edge (or Chrome):

- `tests/unit.html` checks the verdict engine, query parsing, cycle predictions and the Cycle Wrap-Up maths.
- `tests/e2e.html` clicks through the real app: onboarding, logging, food checks, the calendar, the passcode lock and offline caching.

Tests keep their data separate through the `?ns=` parameter, so they never touch your real logs.

## Files

| File | Purpose |
|---|---|
| `index.html` | App shell |
| `app.js` | State, cycle logic, verdict engine, Cycle Wrap-Up, UI and events |
| `data.js` | Nutrition tag weights, about 150 foods (including regional dishes), swap rules, symptoms |
| `styles.css` | Light and dark themes, high contrast, large tap targets |
| `sw.js`, `manifest.webmanifest`, `icon.svg` | PWA files |
| `serve.ps1` | Small local web server |

## How the food verdict works

Each food has nutrition tags such as `mag`, `iron`, `omega3`, `caffeine`, `sodium` and `fried`, and each tag has a weight in `data.js`. A score of 2 or more is **Great choice**. A score of −1.5 or less is **Best to avoid today**. Anything in between is **Eat in moderation**. The verdict then adjusts for:

- **Today's symptoms.** For example, nausea or diarrhoea makes fried, spicy or dairy foods more likely to be marked "avoid".
- **Your personal safe and trigger list.**

A search like "spicy red meat dish and coke" is split into its foods, and each food gets its own verdict.

## Privacy

All data stays in `localStorage` on the device. There's no account and nothing is sent over the network. An optional passcode encrypts the data (AES-GCM, key derived with PBKDF2). You can export your data to JSON, import it, or delete everything.

## Not yet built (needs a backend or AI service)

- Photo recognition. You can take a photo, but you type what's in it.
- SMS reminders.
- End-to-end encrypted cloud sync.
- Wearable integration.
