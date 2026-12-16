# FlowNourish

A mobile-first app that tracks your menstrual cycle and symptoms and gives period nutrition guidance. It runs in the browser and installs as a Progressive Web App (PWA). Everything stays on your device.

**Try it:** https://joyemmanuel12.github.io/FlowNourish/ (on a phone, use "Add to Home Screen" to install it)

![FlowNourish screens: Today, Food check, Calendar, Insights, Settings and Cycle Wrap-Up](docs/screens.png)

## Features

**Track**
- Period calendar with predictions learned from your own cycles, shaded by flow intensity.
- Daily flow (Spotting to Heavy), clots, and nine symptoms rated 1–5 with one tap.
- Water intake, remedies (heat pad, pain reliever, rest and more) and free-text notes.
- "Same as yesterday", undo, and a logging streak.

**Can I eat this?**
- Type or say any food or drink. You get **Great choice**, **Eat in moderation** or **Best to avoid today**, with the reasons.
- 213 foods, including West African, Caribbean, South Asian, East Asian, Latin American, Middle Eastern and East African dishes.
- Meals are split into their foods. Describing words ("fried", "decaf") and small typos are understood.
- Swaps for anything flagged, portion tips, and relief ideas for today's strongest symptoms.
- Verdicts adapt to today's symptoms and to your personal safe and trigger list.
- Explore foods that help each symptom, or browse by cuisine. Log your favourites with one tap.

**Cycle Wrap-Up and Insights**
- After each period: cramps by day, symptom averages compared with last period, what helped, what made things worse, remedies, hydration and notes.
- Your safe and trigger list updates automatically from these patterns.
- Trends per symptom across cycles, cycle history, and a printable **health summary for your doctor**.

**Private and accessible**
- No account and no network requests. Optional passcode encryption (AES-GCM), auto-lock, JSON backup and CSV export.
- Light and dark themes, high contrast, text size, large tap targets, keyboard and screen reader support.
- Works offline, can be installed to the home screen, and has optional reminders.

## Run it

- **Quickest:** double-click `index.html`. Everything works, but offline mode and installing it as an app don't.
- **Full PWA:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File serve.ps1
  ```
  Then open http://localhost:8080. To use it on a phone, put the folder on any static HTTPS host, such as GitHub Pages or Netlify.

There's no build step and there are no dependencies.

## Tests

```powershell
powershell -ExecutionPolicy Bypass -File tests\run.ps1
```

The runner starts the local server if needed and runs both suites in headless Edge (or Chrome):

- `tests/unit.html` covers the verdict engine, search parsing, cycle predictions, the Wrap-Up maths, backups and data migration.
- `tests/e2e.html` clicks through the real app: onboarding, logging, food checks, the calendar, the Wrap-Up, settings, the passcode lock and offline caching.

`tests/screens.html` fills a separate data set with sample logs and shows every screen side by side for visual review. Tests use the `?ns=` parameter to keep their own data, so they never touch your real logs.

## Files

| File | Purpose |
|---|---|
| `index.html` | App shell |
| `app.js` | State, cycle logic, verdict engine, Cycle Wrap-Up, views and actions |
| `data.js` | Nutrition tag weights, foods, swaps, relief ideas, phase tips, symptoms and remedies |
| `styles.css` | Themes, layout and components |
| `sw.js`, `manifest.webmanifest`, `icon.svg` | PWA files |
| `serve.ps1` | Small local web server |
| `docs/verdict-rules.md` | How food verdicts are calculated |

## Not yet built (needs a backend or AI service)

- Photo recognition. You can attach a photo, but you type what's in it.
- SMS reminders.
- Encrypted cloud sync.
- Wearable integration.

FlowNourish is for information only. It is not medical advice.