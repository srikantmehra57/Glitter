import { main } from "./cli.js";
import { UsageError } from "./cli/args.js";
import { diagnostics } from "./redaction.js";

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
  // MCP servers and timers may hold the loop open after the last turn.
  setTimeout(() => process.exit(code), 100).unref();
}, (error: unknown) => {
  if (error instanceof UsageError) {
    process.stderr.write(`glitter: ${error.message}\n`);
    process.exit(2);
  }
  process.stderr.write(`glitter: ${diagnostics.text(error instanceof Error ? error.message : String(error))}\n`);
  process.exit(1);
});
