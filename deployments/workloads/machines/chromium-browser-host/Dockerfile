# CommandAGI hosted browser surface (docs/SURFACES.md §2c).
# The Playwright image ships Chromium + all system deps; we add the thin runtime that speaks the
# CommandAGI agent-runtime contract (frames out, control + think-loop actions in).
FROM mcr.microsoft.com/playwright:v1.49.0-noble

WORKDIR /app
COPY package.json /app/package.json
RUN npm install --omit=dev --no-audit --no-fund
COPY src /app/src
RUN node src/selfcheck.mjs

CMD ["node", "src/main.mjs"]
