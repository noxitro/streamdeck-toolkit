# OpenRouter Usage Stream Deck Plugin

Displays OpenRouter API key usage/remaining for 2 accounts (A/B) on Stream Deck buttons.

## Features
- Two separate actions (Account A / Account B)
- Polls OpenRouter /v1/key to show remaining/limit/%
- Configurable update interval and display format
- Stores API keys locally in Stream Deck settings (never committed)

## Settings (Property Inspector)
- Account Label (e.g. A, B)
- OpenRouter API Key (sk-or-v1-...)
- Update Interval (seconds, default 60)
- Display Format (placeholders: {{label}}, {{rem}}, {{lim}}, {{used}}, {{pct}}, {{err}})
- Error Display (e.g. {{label}}: ERR)

## Safety
- Keep your API keys local. Do not commit them.
- Avoid very short intervals (<30s) to prevent rate limits.
