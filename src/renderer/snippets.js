// The C# snippets Roslyn does not have (it brings prop, ctor, for, foreach, cw and more itself), and
// where to offer them, told from what Roslyn offers at the same place.
'use strict';

const Snippets = (() => {
  const STATEMENT = [
    // name, what it is, the keyword that shows it fits here, the text
    ['try', 'try and catch', 'try', 'try\n{\n\t$0\n}\ncatch (${1:Exception} ${2:ex})\n{\n\t${3:throw;}\n}'],
    ['tryf', 'try and finally', 'try', 'try\n{\n\t$0\n}\nfinally\n{\n\t$1\n}'],
    ['switch', 'switch statement', 'switch', 'switch (${1:value})\n{\n\tcase ${2:0}:\n\t\t$0\n\t\tbreak;\n\tdefault:\n\t\tbreak;\n}'],
  ];
  const TEST = [
    ['fact', 'xUnit test', '[Fact]\npublic void ${1:Does_something}()\n{\n\t$0\n}'],
    ['theory', 'xUnit test with data', '[Theory]\n[InlineData(${1:1})]\npublic void ${2:Does_something}(${3:int n})\n{\n\t$0\n}'],
  ];

  // items: Roslyn's completions ({ label, kind }) for the word `typed` so far; before: the line up to it;
  // text: the whole file.
  // -> [{ label, detail, insert }]
  function extra(items, before, text, typed = '') {
    if (before.trim() && !/[{};)]\s*$|\belse\s*$/.test(before)) return [];
    const keywords = new Set(items.filter((i) => i.kind === 'keyword').map((i) => i.label));
    const have = new Set(items.filter((i) => i.kind === 'snippet').map((i) => i.label));
    const out = STATEMENT.filter(([name, , key]) => (keywords.has(key) || (name !== key && typed.startsWith(key))) && !have.has(name)).map(([label, detail, , insert]) => ({ label, detail, insert }));
    const inBody = keywords.has('for') || keywords.has('try');
    if (!inBody && !before.trim() && /\[(Fact|Theory)\b|\busing Xunit\b|\bclass \w+Tests?\b/.test(text)) out.push(...TEST.map(([label, detail, insert]) => ({ label, detail, insert })));
    return out;
  }

  // Sorts just before `label` itself, so `for` + Tab writes the loop and not the bare keyword.
  const before = (label) => label.slice(0, -1) + String.fromCharCode(label.charCodeAt(label.length - 1) - 1) + '\uffff';

  return { extra, before };
})();

if (typeof module !== 'undefined') module.exports = Snippets;
else window.Snippets = Snippets;
