// What a person reads after a conversion (MD-04, MD-05). Imported by unit-test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { announce, summarize, listFiles, trimOutput } = createRequire(import.meta.url)('../out/conversion/messages.js');

test('one conversion: the notes stand in the notification, more than two in the output channel', () => {
    assert.deepEqual(announce('a.csv', 'a.md', []), { text: 'Converted to a.md', warn: false, details: false });
    assert.deepEqual(announce('a.pdf', 'a.md', ['3 of 6 pages are scans.']),
        { text: 'Converted to a.md. 3 of 6 pages are scans.', warn: true, details: false });
    const many = announce('a.zip', 'a.md', ['One.', 'Two.', 'Three.']);
    assert.match(many.text, /^Converted to a\.md\. There are 3 notes/);
    assert.equal(many.details, true);
});

test('a file without text never says "Converted"', () => {
    const a = announce('photo.jpg', null, ['Text in pictures is not read yet.']);
    assert.equal(a.text, 'No Markdown file was written for photo.jpg. Text in pictures is not read yet.');
    assert.equal(a.warn, true);
});

const run = {
    converted: [{ input: '/x/a.pdf', output: '/x/a.md', warnings: ['3 of 6 pages are scans.'] }, { input: '/x/b.csv', output: '/x/b.md', warnings: [] }],
    nothing: [{ input: '/x/c.jpg', warnings: ['Text in pictures is not read yet.'] }],
    failed: [{ input: '/x/d.docx', error: 'This .docx file is damaged.' }],
    skipped: 2,
};

test('a folder run counts pictures without text apart from failures', () => {
    assert.equal(summarize(run).text,
        'MarkItDown: 2 converted, 1 of them with notes about what is missing or was guessed, 1 with nothing to convert, 1 failed, 2 skipped (cancelled)');
    assert.deepEqual(summarize({ converted: [run.converted[1]], nothing: [], failed: [], skipped: 0 }),
        { text: 'MarkItDown: 1 converted', warn: false, details: false });
});

test('a run that a broken environment ends says why, and nobody cancelled it', () => {
    const stopped = { converted: [], nothing: [], failed: [run.failed[0]], skipped: 4, stopped: 'The MarkItDown Python environment no longer works.' };
    assert.equal(summarize(stopped).text, 'MarkItDown: 0 converted, 1 failed, 4 skipped. The MarkItDown Python environment no longer works.');
});

test('the output channel names every file with its result', () => {
    assert.equal(listFiles(run), [
        '  /x/a.pdf -> /x/a.md', '    3 of 6 pages are scans.', '  /x/b.csv -> /x/b.md',
        '  /x/c.jpg -> nothing to convert', '    Text in pictures is not read yet.',
        '  /x/d.docx -> failed', '    This .docx file is damaged.'].join('\n'));
});

test("Python's messages are cut to their end", () => {
    assert.equal(trimOutput('\n  \n'), '');
    assert.equal(trimOutput('one\r\ntwo\n'), 'one\ntwo');
    const long = trimOutput(Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n'));
    assert.match(long, /^\(4980 lines before this are left out\)\nline 4980\n/);
    assert.match(long, /line 4999$/);
    assert.ok(trimOutput('x'.repeat(100000)).length < 2100);
});
