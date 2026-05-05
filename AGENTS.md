# AGENTS.md

## Cursor Cloud specific instructions

This is a purely static HTML/CSS/JS portfolio website (no build step, no package manager, no backend).

### Running the dev server

```bash
python3 -m http.server 8080
```

This serves the repository root on `http://localhost:8080`. All three pages are accessible at:
- `/index.html` — Homepage/portfolio landing page
- `/scratch.html` — Resume/scratch page
- `/mystery-game.html` — Interactive Zen garden (Karesansui) canvas game

### Notes

- There is no build process, linter, test framework, or package manager in this project.
- All external dependencies (Bootstrap 5.2.3, Bootstrap Icons, Google Fonts) are loaded via CDN — internet access is required for full rendering.
- The `js/scripts.js` file is an intentionally blank placeholder included by `index.html`.
- The Zen garden game (`mystery-game.html`) uses HTML5 Canvas with vanilla JS — drag to rake sand, press Space to place stones.

### System tooling

- **Node.js 20+** and **npm** are pre-installed and available on PATH (via NodeSource apt repo).
- Python 3 is also available (`python3 -m http.server` for dev serving).
