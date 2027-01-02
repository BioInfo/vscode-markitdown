// What each file in test-files/fixtures/ must give. Importing this does nothing but define it.
// Used by scripts/functional-test.mjs and src/test/suite/e2e.test.ts, and usable on the output of a packaged .vsix:
//   EXPECT[name]                 name is the file name in test-files/fixtures/
//   check(name, text, answer?)   text: the Markdown, or null when no .md was written; answer: the runner's RESULT line,
//                                when there is one. Gives null, or what is wrong.
// In an expectation:
//   contains  text that must be there (a wrapped line counts as one)
//   lines     whole lines that must be there: headings and table rows
//   lost      patterns for text the file holds and the converter drops today. Red when it shows up, so that it moves to contains or lines.

// ─────────────────────────────────────────────────────────────────────────────
// PICTURES AND SOUND: what they give is set HERE and nowhere else.
//   { nothing: /reason/ }    no .md is written, and the runner's RESULT line says why
//   { contains: [...] }      basic facts are written
//   { knownFailure: /.../ }  fails today with this error. Shown as KNOWN, not red. Red once it stops failing this way.
const PICTURE = size => ({ nothing: new RegExp(`"ok": true.*Text in pictures is not read yet\\. The picture: ${size} pixels`) });
const SOUND = { nothing: /"ok": true.*Speech is written down only when the setting .*audioTranscription.* is on/ };
const PICTURES_AND_SOUND = {
    'pic.png': PICTURE('60 x 60'),
    'photo.jpg': PICTURE('320 x 200'),
    'scan.jpeg': PICTURE('240 x 160'),
    'badge.gif': PICTURE('200 x 120'),
    'greeting.mp3': SOUND,
    'speech.wav': SOUND,
    'memo.m4a': SOUND,
};
// ─────────────────────────────────────────────────────────────────────────────

const TEXT = {
    'doc.pdf': { contains: ['Hello from PDF fixture.', 'Second line of text.'] },
    'field-report.pdf': {
        contains: [
            'Field Report: Winter Bird Count',
            'Herons were seen at every station, and the salt marsh held more of them than the other two places together.',
            'The first morning was foggy and the last one was clear with a light wind from the north.',
            'Each number is the highest count of the three mornings.',
            'Zoë and André walked the eastern path. The café at the harbour opens at seven.',
            'Η ομίχλη σηκώθηκε λίγο μετά τις εννέα.',
            '冬の湿地にはサギがたくさんいました。',
        ],
        lines: [
            '# Field Report: Winter Bird Count', '## Counts by station', '| Station | Herons | Egrets | Water (cm) |',
            '| North pier | 14 | 3 | 82 |', '| Old mill | 9 | 11 | 47 |', '| Salt marsh | 27 | 6 | 35 |', '| Total | 50 | 20 | 164 |',
        ],
    },
    'plain.docx': { contains: ['Just text, no graphics.'], lines: ['# Plain Doc'] },
    'with_image.docx': {
        contains: ['Quarterly Report', 'This document has an embedded graphic and a table.'],
        lines: ['| Metric | Value |', '| Revenue | $1.2M |'],
    },
    'deck.pptx': { lines: ['# Deck Title', 'Bullet one', 'Bullet two'] },
    'sheet.xlsx': { lines: ['| Name | Score |', '| Alice | 95 |', '| Bob | 88 |'] },
    'awkward.xlsx': { lines: ['| Zip | Sum | State | Note | Count |', '| 02134 | 1234567.891 | N/A | a\\|b | 5 |', '| 00501 | 98765432101234 | open | one<br>two |  |'] },
    'sales.xls': {
        lines: [
            '## Ventes', '| Ville | Unités | Prix |', '| Orléans | 41 | 19.5 |', '| Besançon | 7 | 22.25 |', '| Nîmes | 130 | 18.75 |',
            '## Πόλεις 都市', '| Πόλη | 都市 | Count |', '| Θεσσαλονίκη | 京都 | 12 |', '| Πάτρα | 札幌 | 34 |',
        ],
    },
    'page.html': { contains: ['Para **bold**.'], lines: ['# Title'] },
    'Relatório de café.htm': {
        contains: [
            'A colheita de março chegou três semanas mais cedo do que no ano passado.',
            'Ο ελληνικός καφές ψήνεται αργά στο μπρίκι.',
            '朝の喫茶店は静かで、コーヒーの香りがします。',
        ],
        lines: [
            '# Relatório de café', '## Καφές στην Αθήνα', '## 日本の喫茶店',
            '| Origem | Sacas | Nota |', '| São Tomé | 48 | chocolate e figo |', '| Huíla | 112 | limão |',
            '* Torrar às terças-feiras', '* Moer só na hora',
        ],
    },
    'data.csv': { lines: ['| col1 | col2 |', '| 1 | 2 |', '| 3 | 4 |'] },
    'data.json': { contains: ['{"name":"test","items":[1,2,3]}'] },
    'data.xml': { contains: ['<root><item id="1">alpha</item><item id="2">beta</item></root>'] },
    'voyage.epub': {
        contains: [
            'The ferry left Marseille at dawn with forty passengers and one very old bicycle.',
            'Το πλοίο έφτασε το βράδυ.',
            '港の明かりがきれいでした。',
        ],
        lines: [
            '**Title:** Voyage à la mer Égée', '# Le départ', '# Άφιξη στον Πειραιά',
            '| Leg | Hours |', '| Marseille to Naples | 19 |', '| Naples to Piraeus | 31 |',
        ],
    },
    'analysis.ipynb': {
        contains: ['Monthly totals for the first quarter. Σύνολο βροχής, 雨の量.'],
        lines: [
            '# Rainfall in Évora',
            "rain = {'January': 71, 'February': 58, 'March': 44}",
            "print('quarter total', sum(rain.values()))",
            'max(rain, key=rain.get)', 'quarter total 173', "'January'",
        ],
    },
    'outlook.msg': {
        contains: ['The quarterly meeting moves to Thursday the 14th at half past nine.', 'Καλημέρα σε όλους. よろしくお願いします。'],
        lines: [
            '**From:** renee@example.com', '**To:** Zoë Example', '**Subject:** Réunion moved to Thursday',
            'Dear Zoë,', 'Renée',
        ],
    },
    'bundle.zip': {
        contains: [
            'This page sits at the top of the zip file.',
            'We agreed to plant the pear trees along the south wall in November.',
            '{"members": ["Åsa", "Βασίλης", "陽子"]}',
        ],
        lines: [
            '## File: prices.csv', '| item | price | note |', '| Crème brûlée | 6.50 | maison |',
            '| μπακλαβάς | 4.00 | με καρύδια |', '| 抹茶アイス | 5.25 | 季節限定 |',
            '## File: welcome.htm', '# Welcome to the archive',
            '## File: minutes/garden.docx', '# Minutes of the garden club',
            '## File: minutes/members.json',
        ],
    },
};

export const EXPECT = { ...TEXT, ...PICTURES_AND_SOUND };

const squeeze = s => s.normalize('NFC').replace(/\s+/g, ' ').trim();

export function check(name, text, answer) {
    const spec = EXPECT[name.normalize('NFC')];
    if (!spec) { return 'no expectation for this file'; }
    const reason = spec.knownFailure ?? spec.nothing;
    if (reason) {
        if (text !== null) { return `a file was written, expected ${spec.nothing ? 'none' : 'the known failure'}`; }
        return answer === undefined || reason.test(answer) ? null : `failed or said nothing in another way: ${answer}`;
    }
    if (text === null) { return 'not written'; }

    const all = squeeze(text);
    const lines = text.split('\n').map(squeeze);
    const lineSet = new Set(lines);
    const wrong = [
        ...(spec.contains ?? []).filter(s => !all.includes(squeeze(s))).map(s => `missing: ${s}`),
        ...(spec.lines ?? []).filter(s => !lineSet.has(squeeze(s))).map(s => `missing line: ${s}`),
        ...(spec.lost ?? []).filter(re => re.test(text)).map(re => `no longer lost, move it to lines: ${re.source}`),
    ];
    return wrong.length ? wrong.join('; ') : null;
}
