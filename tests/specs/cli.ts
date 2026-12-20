import { spawn as spawnChild } from 'node:child_process';
import { once } from 'node:events';
import { open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createFixture } from 'fs-fixture';
import { describe, test, expect } from 'manten';
import spawn from 'nano-spawn';
import packageJson from '../../package.json' with { type: 'json' };
import { createMarker } from '../utils/create-marker.ts';
import { commentMarkCli } from '../utils/comment-mark-cli.ts';

describe('CLI', () => {
	test('prints the complete unexpected error for a long file path', async () => {
		const path = `/${'x'.repeat(70_000)}`;
		const invocation = commentMarkCli(path);

		await expect(invocation).rejects.toMatchObject({ exitCode: 1 });
		const { stderr } = await invocation.catch(error => error);
		expect(stderr).toContain('ENAMETOOLONG');
		expect(stderr.includes(path)).toBe(true);
	});

	test('prints the complete error for a long malformed attribute', async () => {
		const attribute = 'x'.repeat(300_000);
		await using fixture = await createFixture({ 'README.md': `<!-- a ${attribute} -->value<!-- /a -->` });
		const invocation = commentMarkCli(fixture.getPath('README.md'), '--a=new');

		await expect(invocation).rejects.toMatchObject({ exitCode: 1 });
		const { stderr } = await invocation.catch(error => error);
		const expected = `Error: [comment-mark] Invalid marker attribute: "${attribute}"`;
		expect(stderr.length).toBe(expected.length);
		expect(stderr).toBe(expected);
	});

	test('prints the complete malformed attribute error in read mode', async () => {
		const attribute = 'x'.repeat(300_000);
		await using fixture = await createFixture({ 'README.md': `<!-- a ${attribute} -->value<!-- /a -->` });
		const invocation = commentMarkCli(fixture.getPath('README.md'));

		await expect(invocation).rejects.toMatchObject({ exitCode: 1 });
		const { stderr } = await invocation.catch(error => error);
		const expected = `Error: [comment-mark] Invalid marker attribute: "${attribute}"`;
		expect(stderr.length).toBe(expected.length);
		expect(stderr).toBe(expected);
	});

	test('runs the source CLI', async () => {
		const cliPath = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

		const { stdout } = await spawn(process.execPath, [cliPath, '--version']);

		expect(stdout).toBe(packageJson.version);
	});

	test('sources name, description, and version from package.json', async () => {
		const { stdout: versionOutput } = await commentMarkCli('--version');
		expect(versionOutput).toBe(packageJson.version);

		const { stdout: helpOutput } = await commentMarkCli('--help');
		expect(helpOutput).toContain(packageJson.name);
		expect(helpOutput).toContain(packageJson.description);

		const { stdout: shortHelpOutput } = await commentMarkCli('-h');
		expect(shortHelpOutput).toBe(helpOutput);
	});

	test('lists detected markers as JSON when no selector flags are passed', async () => {
		await using fixture = await createFixture({
			'README.md': `${createMarker('a', 'hello world')}\n<!-- b -->\nmulti\nline\n<!-- /b -->\n`,
		});

		const { stdout } = await commentMarkCli(fixture.getPath('README.md'));

		expect(JSON.parse(stdout)).toStrictEqual([
			{
				tagName: 'a',
				attributes: {},
				content: 'hello world',
			},
			{
				tagName: 'b',
				attributes: {},
				content: '\nmulti\nline\n',
			},
		]);
	});

	test('prints complete JSON for large marker content', async () => {
		const content = 'x'.repeat(1024 * 1024);
		await using fixture = await createFixture({ 'README.md': createMarker('a', content) });

		const { stdout } = await commentMarkCli(fixture.getPath('README.md'));

		expect(JSON.parse(stdout)).toStrictEqual([{
			tagName: 'a',
			attributes: {},
			content,
		}]);
	});

	test('exits quietly when the read-mode output reader closes early', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a', 'x'.repeat(1024 * 1024)) });
		const cliPath = fileURLToPath(new URL('../../dist/cli.mjs', import.meta.url));
		const child = spawnChild(process.execPath, [cliPath, fixture.getPath('README.md')], { timeout: 5000 });
		let stderr = '';
		child.stderr.setEncoding('utf8').on('data', (chunk) => {
			stderr += chunk;
		});
		child.stdout.once('data', () => child.stdout.destroy());

		const [code, signal] = await once(child, 'close');
		expect([code, signal, stderr]).toStrictEqual([0, null, '']);
	});

	test('reports read-mode stdout write errors other than EPIPE', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a', 'value') });
		await using file = await open(fixture.getPath('README.md'), 'r');
		const cliPath = fileURLToPath(new URL('../../dist/cli.mjs', import.meta.url));
		const child = spawnChild(process.execPath, [cliPath, fixture.getPath('README.md')], {
			stdio: ['ignore', file.fd, 'pipe'],
			timeout: 5000,
		});
		let stderr = '';
		child.stderr!.setEncoding('utf8').on('data', (chunk) => {
			stderr += chunk;
		});

		const [code, signal] = await once(child, 'close');
		expect([code, signal]).toStrictEqual([1, null]);
		expect(stderr).toMatch(/^Error: .*EBADF/);
	});

	test('prints an empty JSON array in read mode when no markers exist', async () => {
		await using fixture = await createFixture({ 'README.md': '<!-- ordinary comment -->\n' });

		const { stdout } = await commentMarkCli(fixture.getPath('README.md'));

		expect(JSON.parse(stdout)).toStrictEqual([]);
	});

	test('allows setting markers named like control flags', async () => {
		await using fixture = await createFixture({
			'README.md': `${createMarker('help', 'stale')}\n${createMarker('version', '1.0.0')}\n`,
		});

		await commentMarkCli(fixture.getPath('README.md'), '--help=docs', '--version=2.0.0');

		expect(await fixture.readFile('README.md', 'utf8')).toBe(
			`${createMarker('help', '\ndocs\n')}\n${createMarker('version', '\n2.0.0\n')}\n`,
		);
	});

	test('updates a marked section in place', async () => {
		await using fixture = await createFixture({
			'README.md': `## Contributors\n${createMarker('contributors', 'stale')}\n`,
		});

		await commentMarkCli(fixture.getPath('README.md'), '--contributors=Jane Doe');

		expect(await fixture.readFile('README.md', 'utf8')).toBe(
			`## Contributors\n${createMarker('contributors', '\nJane Doe\n')}\n`,
		);
	});

	test('reports changed selectors when their combined replacement hides markers', async () => {
		const input = 'Example: <!-- a --><!-- /a -->\n\n<!-- b -->old<!-- /b -->';
		await using fixture = await createFixture({ 'README.md': input });
		await expect(commentMarkCli(fixture.getPath('README.md'), '--a=```js\nx\n```', '--b=new')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Replacement for "a", "b" would change the document\'s markers'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(input);
	});

	test('rejects a combined update that changes a marker line context', async () => {
		const input = 'x <!-- a --><!-- /a --><!-- b --><!-- /b -->\n2. ~~~\n   <!-- c -->old<!-- /c -->\n   ~~~';
		await using fixture = await createFixture({ 'README.md': input });
		await expect(commentMarkCli(fixture.getPath('README.md'), '--a=\n', '--b=\ntext')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('would change the document\'s markers'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(input);
	});

	test('selects a marker by attribute', async () => {
		await using fixture = await createFixture({
			'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
		});

		await commentMarkCli(fixture.getPath('README.md'), "--item[kind='fruit']=pear");

		expect(await fixture.readFile('README.md', 'utf8')).toBe(
			'<!-- item kind="fruit" -->\npear\n<!-- /item -->\n',
		);
	});

	test('updates multiple markers with multiline values', async () => {
		await using fixture = await createFixture({
			'README.md': `${createMarker('a')}\n${createMarker('b')}\n`,
		});

		await commentMarkCli(fixture.getPath('README.md'), '--a=first', '--b=second\nline');

		expect(await fixture.readFile('README.md', 'utf8')).toBe(
			`${createMarker('a', '\nfirst\n')}\n<!-- b -->\nsecond\nline\n<!-- /b -->\n`,
		);
	});

	test('pads a trailing-newline value with or without an attribute update', async () => {
		await using contentOnly = await createFixture({ 'README.md': `${createMarker('a')}\n` });
		await using withAttribute = await createFixture({ 'README.md': `${createMarker('a')}\n` });

		await commentMarkCli(contentOnly.getPath('README.md'), '--a=**Bold**\n');
		await commentMarkCli(withAttribute.getPath('README.md'), '--a=**Bold**\n', '--a.k=v');

		expect(await contentOnly.readFile('README.md', 'utf8')).toBe('<!-- a -->\n**Bold**\n<!-- /a -->\n');
		expect(await withAttribute.readFile('README.md', 'utf8')).toBe('<!-- a k="v" -->\n**Bold**\n<!-- /a -->\n');
	});

	test('reports per-selector outcomes and exits non-zero when markers are missing', async () => {
		await using fixture = await createFixture({
			'README.md': `${createMarker('a', 'stale')}\n${createMarker('b', '\nsame\n')}\n`,
		});

		const invocation = commentMarkCli(fixture.getPath('README.md'), '--a=fresh', '--b=same', '--nope=x');

		await expect(invocation).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringMatching(/Updated: a[\s\S]*Unchanged: b[\s\S]*Missing: nope/),
		});
		await expect(invocation).rejects.toMatchObject({
			stderr: expect.stringMatching(/Saved .*\. Updated 1 selector; 1 unchanged; 1 missing\./),
		});

		// Valid updates are still saved when other selectors are missing.
		expect(await fixture.readFile('README.md', 'utf8')).toBe(
			`${createMarker('a', '\nfresh\n')}\n${createMarker('b', '\nsame\n')}\n`,
		);
	});

	test('exits successfully when all requested values already match', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a', '\nsame\n') });

		const { stderr } = await commentMarkCli(fixture.getPath('README.md'), '--a=same');

		expect(stderr).toContain('is unchanged. All 1 requested selectors already match.');
		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('a', '\nsame\n'));
	});

	test('repeating a line-start update leaves the file unchanged', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a') });
		await commentMarkCli(fixture.getPath('README.md'), '--a=same');
		const firstResult = await fixture.readFile('README.md', 'utf8');
		const { stderr } = await commentMarkCli(fixture.getPath('README.md'), '--a=same');
		expect(firstResult).toBe(createMarker('a', '\nsame\n'));
		expect(await fixture.readFile('README.md', 'utf8')).toBe(firstResult);
		expect(stderr).toContain('is unchanged. All 1 requested selectors already match.');
	});

	test('saves container formatting changes even when read content is unchanged', async () => {
		await using fixture = await createFixture({ 'README.md': '> <!-- a -->\n>x\n><!-- /a -->' });
		const { stderr } = await commentMarkCli(fixture.getPath('README.md'), '--a=\nx\n');
		expect(stderr).toContain('Updated: a');
		expect(await fixture.readFile('README.md', 'utf8')).toBe('> <!-- a -->\n> x\n> <!-- /a -->');
	});

	test('exits non-zero without writing when every requested marker is missing', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a', 'value') });

		await expect(commentMarkCli(fixture.getPath('README.md'), '--nope1=x', '--nope2=y')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('No matching markers found for any of the 2 requested selectors'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('a', 'value'));
	});

	test('clears a section when the value is empty', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a', 'gone') });

		await commentMarkCli(fixture.getPath('README.md'), '--a=');

		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('a'));
	});

	test('exits non-zero when a valueless flag is passed', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a') });

		await expect(commentMarkCli(fixture.getPath('README.md'), '--a')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('No value provided for flag "--a"'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('a'));
	});

	test('validates a non-ASCII assignment as a selector, not an extra file', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a') });

		await expect(commentMarkCli(fixture.getPath('README.md'), '--短い=x')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Invalid selector: "短い"'),
		});
	});

	test('treats a control flag after -- as a positional argument', async () => {
		await expect(commentMarkCli('README.md', '--', '--help')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Unexpected extra arguments: --help'),
		});
	});

	test('rejects a single-dash flag instead of reading the file', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a', 'old') });

		await expect(commentMarkCli(fixture.getPath('README.md'), '-a=new')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Unknown flag "-a=new"'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('a', 'old'));
	});

	test('exits non-zero when a control flag is repeated', async () => {
		// A repeated `--help` must not fall through to read mode.
		await expect(commentMarkCli('--help', '--help')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Flag "--help" was specified 2 times'),
		});
	});

	test('counts the short help alias toward the duplicate check', async () => {
		await expect(commentMarkCli('-h', '-h')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Flag "--help" was specified 2 times'),
		});
	});

	test('rejects a duplicate control flag before showing help', async () => {
		// The bare flag and the valued flag are the same name, so the outcome
		// must not depend on which one comes first.
		await expect(commentMarkCli('--help', '--help=docs')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Flag "--help" was specified 2 times'),
		});
	});

	test('exits non-zero when the same flag is passed multiple times', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a') });

		await expect(commentMarkCli(fixture.getPath('README.md'), '--a=1', '--a=2')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Flag "--a" was specified 2 times'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('a'));
	});

	test('exits non-zero on unexpected extra positional arguments', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a') });

		await expect(commentMarkCli(fixture.getPath('README.md'), 'extra', '--a=1')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Unexpected extra arguments: extra'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('a'));
	});

	test('reports an unterminated marker as missing and leaves the file untouched', async () => {
		await using fixture = await createFixture({ 'README.md': '<!-- a -->never closed\n' });

		await expect(commentMarkCli(fixture.getPath('README.md'), '--a=x')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('No matching markers found for any of the 1 requested selectors'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe('<!-- a -->never closed\n');
	});

	test('exits non-zero when the file does not exist', async () => {
		await expect(commentMarkCli('/nonexistent/path/README.md', '--a=hi')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('ENOENT'),
		});
	});

	test('reports missing selectors when the remaining requested values already match', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('a', '\nsame\n') });

		await expect(commentMarkCli(fixture.getPath('README.md'), '--a=same', '--nope=x')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringMatching(/Unchanged: a[\s\S]*Missing: nope/),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('a', '\nsame\n'));
	});

	test('updates a marker named like an Object prototype property', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('__proto__', 'old') });

		await commentMarkCli(fixture.getPath('README.md'), '--__proto__=NEW');

		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('__proto__', '\nNEW\n'));
	});

	test('exits non-zero when a reserved marker name is passed multiple times', async () => {
		await using fixture = await createFixture({ 'README.md': createMarker('__proto__') });

		await expect(commentMarkCli(fixture.getPath('README.md'), '--__proto__=1', '--__proto__=2')).rejects.toMatchObject({
			exitCode: 1,
			stderr: expect.stringContaining('Flag "--__proto__" was specified 2 times'),
		});
		expect(await fixture.readFile('README.md', 'utf8')).toBe(createMarker('__proto__'));
	});

	describe('attribute updates', () => {
		test('updates an attribute and preserves the other attributes and content', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" size="small" -->apple<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), '--item.kind=vegetable');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="vegetable" size="small" -->apple<!-- /item -->\n',
			);
		});

		test('adds an attribute the marker did not have', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), '--item.updated=2026-09-23');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="fruit" updated="2026-09-23" -->apple<!-- /item -->\n',
			);
		});

		test('sets an empty attribute value', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), '--item.kind=');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="" -->apple<!-- /item -->\n',
			);
		});

		test('updates content and attributes together, independent of flag order', async () => {
			const content = '<!-- item kind="fruit" -->apple<!-- /item -->\n';
			const expected = '<!-- item kind="vegetable" -->\npear\n<!-- /item -->\n';

			await using first = await createFixture({ 'README.md': content });
			await commentMarkCli(first.getPath('README.md'), '--item=pear', '--item.kind=vegetable');
			expect(await first.readFile('README.md', 'utf8')).toBe(expected);

			await using second = await createFixture({ 'README.md': content });
			await commentMarkCli(second.getPath('README.md'), '--item.kind=vegetable', '--item=pear');
			expect(await second.readFile('README.md', 'utf8')).toBe(expected);
		});

		test('narrows by an attribute predicate and updates another attribute', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), "--item[kind='fruit'].size=large");

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="fruit" size="large" -->apple<!-- /item -->\n',
			);
		});

		test('treats a dot inside a predicate value as part of the selector', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item file="package.json" -->apple<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), "--item[file='package.json'].kind=metadata");

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item file="package.json" kind="metadata" -->apple<!-- /item -->\n',
			);
		});

		test('updates only the first match', async () => {
			await using fixture = await createFixture({
				'README.md': `${createMarker('item', 'one')}\n${createMarker('item', 'two')}\n`,
			});

			await commentMarkCli(fixture.getPath('README.md'), '--item.role=first');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				`<!-- item role="first" -->one<!-- /item -->\n${createMarker('item', 'two')}\n`,
			);
		});

		test('updates distinct markers through selectors that share a tag name', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item id="one" -->one<!-- /item -->\n<!-- item id="two" -->two<!-- /item -->\n',
			});

			// The attribute flag targets the first `item`; the content flag targets
			// the second through its `id`. They address different markers, so both
			// must apply even though they share a tag name.
			await commentMarkCli(
				fixture.getPath('README.md'),
				'--item.role=first',
				'--item[id=two]=new',
			);

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item id="one" role="first" -->one<!-- /item -->\n<!-- item id="two" -->\nnew\n<!-- /item -->\n',
			);
		});

		test('preserves the written attribute formatting', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item\n  kind\n    =\n    "fruit"\n-->apple<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), '--item.kind=vegetable');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item\n  kind\n    =\n    "vegetable"\n-->apple<!-- /item -->\n',
			);
		});

		test('pads multiline content with an attribute', async () => {
			await using fixture = await createFixture({ 'README.md': createMarker('item') });

			await commentMarkCli(fixture.getPath('README.md'), '--item=first\nline', '--item.role=note');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item role="note" -->\nfirst\nline\n<!-- /item -->',
			);
		});

		test('uses document line endings around multiline content with an attribute', async () => {
			await using fixture = await createFixture({ 'README.md': '# T\r\n<!-- a --><!-- /a -->\r\n' });

			await commentMarkCli(fixture.getPath('README.md'), '--a=x\ny', '--a.k=v');

			expect(await fixture.readFile('README.md', 'utf8')).toBe('# T\r\n<!-- a k="v" -->\r\nx\ny\r\n<!-- /a -->\r\n');
		});

		test('pads content the same way with or without an attribute update', async () => {
			for (const [content, expected] of [
				['\nx\ny\n', '\nx\ny\n'],
				['# Heading', '\n# Heading\n'],
			]) {
				await using fixture = await createFixture({
					'content.md': createMarker('a'),
					'attribute.md': createMarker('a'),
				});

				await commentMarkCli(fixture.getPath('content.md'), `--a=${content}`);
				await commentMarkCli(fixture.getPath('attribute.md'), `--a=${content}`, '--a.k=v');

				expect(await fixture.readFile('content.md', 'utf8')).toBe(`<!-- a -->${expected}<!-- /a -->`);
				expect(await fixture.readFile('attribute.md', 'utf8')).toBe(`<!-- a k="v" -->${expected}<!-- /a -->`);
			}
		});

		test('keeps markers named like control flags attribute-settable', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- help kind="old" -->docs<!-- /help -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), '--help.kind=new');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- help kind="new" -->docs<!-- /help -->\n',
			);
		});

		test('counts several fields under one selector as one result', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			const { stderr } = await commentMarkCli(
				fixture.getPath('README.md'),
				'--item.kind=vegetable',
				'--item.size=small',
			);

			expect(stderr).toMatch(/Updated: item/);
			expect(stderr).toContain('Updated 1 selector.');
			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="vegetable" size="small" -->apple<!-- /item -->\n',
			);
		});

		test('reports an already-matching attribute as unchanged', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			const { stderr } = await commentMarkCli(fixture.getPath('README.md'), '--item.kind=fruit');

			expect(stderr).toContain('is unchanged. All 1 requested selectors already match.');
			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="fruit" -->apple<!-- /item -->\n',
			);
		});

		test('saves matched attribute updates while reporting a missing selector', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			await expect(commentMarkCli(
				fixture.getPath('README.md'),
				'--item.kind=vegetable',
				'--nope.kind=x',
			)).rejects.toMatchObject({
				exitCode: 1,
				stderr: expect.stringMatching(/Updated: item[\s\S]*Missing: nope/),
			});
			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="vegetable" -->apple<!-- /item -->\n',
			);
		});

		test('rejects an invalid attribute name before writing', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			await expect(commentMarkCli(fixture.getPath('README.md'), '--item.=x')).rejects.toMatchObject({
				exitCode: 1,
				stderr: expect.stringContaining('Invalid attribute name'),
			});
			await expect(commentMarkCli(fixture.getPath('README.md'), '--item.kind.extra=x')).rejects.toMatchObject({
				exitCode: 1,
				stderr: expect.stringContaining('Invalid attribute name'),
			});
			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="fruit" -->apple<!-- /item -->\n',
			);
		});

		test('rejects a repeated assignment to the same attribute', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			await expect(commentMarkCli(
				fixture.getPath('README.md'),
				'--item.kind=a',
				'--item.kind=b',
			)).rejects.toMatchObject({
				exitCode: 1,
				stderr: expect.stringContaining('Flag "--item.kind" was specified 2 times'),
			});
			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="fruit" -->apple<!-- /item -->\n',
			);
		});

		test('leaves the file unchanged when an attribute value cannot be written', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			await expect(commentMarkCli(fixture.getPath('README.md'), '--item.kind=x-->y')).rejects.toMatchObject({
				exitCode: 1,
				stderr: expect.stringContaining('cannot contain'),
			});
			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="fruit" -->apple<!-- /item -->\n',
			);
		});

		test('rejects an invalid attribute value even when its selector is missing', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item -->old<!-- /item -->\n',
			});

			await expect(commentMarkCli(
				fixture.getPath('README.md'),
				'--item=new',
				'--missing.kind=x-->y',
			)).rejects.toMatchObject({
				exitCode: 1,
				stderr: expect.stringContaining('cannot contain'),
			});

			// The valid update must not be written when another requested value
			// cannot be written, even though its selector matches nothing.
			expect(await fixture.readFile('README.md', 'utf8')).toBe('<!-- item -->old<!-- /item -->\n');
		});

		test('accepts an unquoted predicate value containing a bracket', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item file="a[b" -->apple<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), '--item[file=a[b].kind=new');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item file="a[b" kind="new" -->apple<!-- /item -->\n',
			);
		});

		test('resolves every selector against the original document', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="a" -->one<!-- /item -->\n<!-- item kind="b" -->two<!-- /item -->\n',
			});

			await commentMarkCli(
				fixture.getPath('README.md'),
				'--item[kind=a].kind=b',
				'--item[kind=b]=new',
			);

			// The first flag changes marker one to `kind="b"`, which would make it
			// match the second flag. Because selection uses the document as read,
			// the second flag still targets marker two.
			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="b" -->one<!-- /item -->\n<!-- item kind="b" -->\nnew\n<!-- /item -->\n',
			);
		});

		test('sets an attribute named like an Object prototype property', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item -->old<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), '--item.__proto__=value');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item __proto__="value" -->old<!-- /item -->\n',
			);
		});

		test('rejects different selectors that target the same marker', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item id="x" -->old<!-- /item -->\n',
			});

			await expect(commentMarkCli(
				fixture.getPath('README.md'),
				'--item.kind=fruit',
				'--item[id=x].size=small',
			)).rejects.toMatchObject({
				exitCode: 1,
				stderr: expect.stringContaining('both target the marker'),
			});
			expect(await fixture.readFile('README.md', 'utf8')).toBe('<!-- item id="x" -->old<!-- /item -->\n');
		});

		test('clears content while setting an attribute', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" -->apple<!-- /item -->\n',
			});

			await commentMarkCli(fixture.getPath('README.md'), '--item=', '--item.kind=vegetable');

			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="vegetable" --><!-- /item -->\n',
			);
		});

		test('counts a grouped unchanged selector and a grouped missing selector once', async () => {
			await using fixture = await createFixture({
				'README.md': '<!-- item kind="fruit" size="small" -->apple<!-- /item -->\n',
			});

			await expect(commentMarkCli(
				fixture.getPath('README.md'),
				'--item.kind=fruit',
				'--item.size=small',
				'--nope.a=1',
				'--nope.b=2',
			)).rejects.toMatchObject({
				exitCode: 1,
				stderr: expect.stringMatching(/Unchanged: item[\s\S]*Missing: nope/),
			});
			expect(await fixture.readFile('README.md', 'utf8')).toBe(
				'<!-- item kind="fruit" size="small" -->apple<!-- /item -->\n',
			);
		});
	});
});
