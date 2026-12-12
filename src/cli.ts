import { defaultHelp, renderToString } from 'cleye/help';
import packageJson from '../package.json' with { type: 'json' };
import { CliError } from './cli/cli-error.ts';
import { parseArguments } from './cli/parse-arguments.ts';
import { readMarkers } from './cli/read-markers.ts';
import { updateMarkers } from './cli/update-markers.ts';

const { description, name, version } = packageJson;

const helpOptions = {
	description,
	usage: `${name} <file> [--<selector>=<value>...] [--<selector>.<attribute>=<value>...]`,
	examples: [
		`${name} README.md --lastUpdated="$(date -Iseconds)"`,
		`${name} README.md --item.status="archived"`,
		`${name} README.md --"contributors[role='maintainer']"="$(git shortlog -se HEAD -- .)"`,
	],
};

// Runs the command and returns its exit code.
const run = async () => {
	const command = parseArguments(process.argv.slice(2));

	if (command === 'help') {
		console.log(renderToString(defaultHelp({
			name,
			help: helpOptions,
		})));
		return 0;
	}

	if (command === 'version') {
		console.log(version);
		return 0;
	}

	const { filePath, updates } = command;
	if (updates.size === 0) {
		await readMarkers(filePath);
		return 0;
	}

	return updateMarkers(filePath, updates);
};

// The process never calls `process.exit()`: it sets the exit code and lets Node
// exit once stdout and stderr drain, so piped output is never cut off.
try {
	process.exitCode = await run();
} catch (error) {
	// CLI errors and the library's own errors explain themselves; unexpected
	// failures keep their stack.
	if (error instanceof CliError || (error instanceof Error && error.message.startsWith('[comment-mark] '))) {
		console.error(`Error: ${error.message}`);
	} else {
		console.error(error);
	}
	process.exitCode = 1;
}
