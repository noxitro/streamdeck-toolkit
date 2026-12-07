import streamDeck from "@elgato/streamdeck";

import { OpenRouterKeyAction } from "./actions/openrouter-key";

// Not "trace": that level logs every message, including the API keys in the key settings.
streamDeck.logger.setLevel("info");

streamDeck.actions.registerAction(new OpenRouterKeyAction());

await streamDeck.connect();
