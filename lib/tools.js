import { readFileSync } from 'node:fs';

// Titles, descriptions, annotations and schemas are the hosted server's own, exported to tools.json.
// The two servers must expose the same tools with the same names, arguments and defaults, or an
// assistant switching between them silently changes behaviour. Never edit that file by hand.
export const TOOLS = JSON.parse(readFileSync(new URL('./tools.json', import.meta.url), 'utf8'));

export const getTool = (name) => TOOLS.find((tool) => tool.name === name);
