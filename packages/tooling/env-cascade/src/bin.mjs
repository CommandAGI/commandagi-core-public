#!/usr/bin/env node
// The `commandagi-secrets` command (./cli.mjs says what it does).
import { main } from './cli.mjs';

process.exit(await main(process.argv.slice(2)));
