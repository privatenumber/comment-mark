import { scan } from 'type-flag';
import { encodeAttributeValue, isAttributeName } from '../parser/parse-attributes.ts';
import { CliError } from './cli-error.ts';

// One selector's requested changes. `content` stays undefined when no content
// flag was given, so `--item=` still sets an empty section.
export type SelectorUpdate = {
	content: string | undefined;
	attributes: Map<string, string>;
};

// Only bare controls are reserved. `--help=docs` updates a marker named `help`.
const grammar = {
	exactOnly: true,
	options: new Map([
		['--help', { name: 'help' }],
		['-h', { name: 'help' }],
		['--version', { name: 'version' }],
	]),
};

// In `--item[file='a.b=c'].status=ok`, both separators must be outside predicates and quotes.
const parseAssignment = (argument: string) => {
	if (!argument.startsWith('--')) {
		throw new CliError(`Unknown flag ${JSON.stringify(argument)} (expected --<selector>=<value>)`);
	}

	let inPredicate = false;
	let quote = '';
	let dot = -1;
	let index = 2;
	for (; index < argument.length; index += 1) {
		const character = argument[index];

		if (quote !== '') {
			if (character === quote) {
				quote = '';
			}
		} else if (character === '"' || character === "'") {
			quote = character;
		} else if (character === '[' || character === ']') {
			// Predicates do not nest. A second `[` is part of the value.
			inPredicate = character === '[';
		} else if (!inPredicate && character === '.' && dot === -1) {
			dot = index;
		} else if (!inPredicate && character === '=') {
			break;
		}
	}

	const target = argument.slice(2, index);
	const selector = dot === -1 ? target : argument.slice(2, dot);
	const attribute = dot === -1 ? undefined : argument.slice(dot + 1, index);
	if (selector === '') {
		throw new CliError(`Invalid flag ${JSON.stringify(argument)} (expected --<selector>=<value> or --<selector>.<attribute>=<value>)`);
	}
	if (attribute !== undefined && !isAttributeName(attribute)) {
		throw new CliError(`Invalid attribute name in flag ${JSON.stringify(argument)} (expected --<selector>.<attribute>=<value>)`);
	}
	if (index === argument.length) {
		throw new CliError(`No value provided for flag "--${target}" (expected --${target}=<value>)`);
	}

	const value = argument.slice(index + 1);
	if (attribute !== undefined) {
		// Validate even when the selector won't match a marker.
		encodeAttributeValue(value, undefined);
	}

	return {
		target,
		selector,
		attribute,
		value,
	};
};

/**
 * Turns the CLI arguments into a control name, or the file and its updates (empty
 * for a read). Throws `CliError` for flag syntax that does not form a command.
 * Selector syntax is checked later by the library, and an unwritable attribute
 * value throws the library's own error.
 */
export const parseArguments = (argv: readonly string[]) => {
	const files: string[] = [];
	// Grouped by selector so several flags can address the same marker: one
	// content flag and any number of distinct attribute flags.
	const updates = new Map<string, SelectorUpdate>();
	const flagCounts = new Map<string, number>();
	// `--help` wins over `--version` in either order.
	let control: 'help' | 'version' | undefined;

	for (const token of scan(argv, grammar)) {
		if (token.kind === 'end') {
			files.push(...argv.slice(token.index + 1));
			break;
		}
		if (token.kind === 'argument') {
			files.push(token.raw);
			continue;
		}

		let flag: string;
		if (token.kind === 'switch') {
			flag = token.name;
			if (control !== 'help') {
				control = token.name === 'help' ? 'help' : 'version';
			}
		} else {
			const {
				target, selector, attribute, value,
			} = parseAssignment(token.raw);
			flag = target;

			let update = updates.get(selector);
			if (!update) {
				update = {
					content: undefined,
					attributes: new Map(),
				};
				updates.set(selector, update);
			}

			if (attribute === undefined) {
				update.content = value;
			} else {
				update.attributes.set(attribute, value);
			}
		}
		flagCounts.set(flag, (flagCounts.get(flag) ?? 0) + 1);
	}

	// Reject duplicates before acting on a control flag, so the outcome does not
	// depend on argument order.
	for (const [selector, count] of flagCounts) {
		if (count > 1) {
			throw new CliError(`Flag "--${selector}" was specified ${count} times; each flag can only be set once`);
		}
	}

	// Control flags come before the file requirement, so `--help` and
	// `--version` work on their own.
	if (control) {
		return control;
	}

	const [filePath] = files;

	if (!filePath) {
		throw new CliError('Missing required parameter "<file>"');
	}

	if (files.length > 1) {
		throw new CliError(`Unexpected extra arguments: ${files.slice(1).join(', ')}`);
	}

	return {
		filePath,
		updates,
	};
};
