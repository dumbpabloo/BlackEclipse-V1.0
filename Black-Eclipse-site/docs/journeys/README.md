# Capturing journey screenshots

Every screenshot published with a journey must come from the running app, not a
mock-up. Capture them with the desktop build:

1. `npm install` then `npm run desktop:refresh`.
2. Follow the journey's prompts in order.
3. Save each capture under `docs/journeys/captures/<journey>/<step>.png` from the
   live window (the Artifact Center keeps the produced files).
4. Re-run `python scripts/build-docs-site.py` after adding a capture; the
   generator only publishes pages listed in `docs/site.json`.

A journey without captures still publishes its text; the site never inserts a
placeholder image that pretends to be a screenshot.
