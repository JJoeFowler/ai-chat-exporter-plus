/**
 * The fixes from the first review of the generative-UI change: what a
 * model-written template may do and how much, how a template is read as Svelte
 * and SVG read it, and code that must stay code. Each test says what went
 * wrong before, most of them found by running ChatGPT's own drawings through
 * the code (tests/fixtures/chatgpt/genui-corpus).
 */
import { describe, expect, it } from 'vitest';
import {
  drawingBudget,
  evalExpr,
  ExprError,
  type Budget,
} from '../../../src/adapters/chatgpt/genui/expr';
import { expandTemplate, toValidSvg } from '../../../src/adapters/chatgpt/genui/svg';
import { extractGenuiVisuals } from '../../../src/adapters/chatgpt/genui/visuals';

const keyOf = (n: number) => `m:${n}`;

describe('genui expressions after review', () => {
  // ChatGPT writes `score > 0 ? .38 : .14` all the time. Read as optional
  // chaining (`?.`), it refused four of the fifteen drawings in a real test chat.
  it('reads ?. before a digit as a ternary and a number, as JavaScript does', () => {
    // Arrange: the faces drawing's expression.
    const src = 'score>0?.38:.14';

    // Act: evaluate it either way round.
    const values = [evalExpr(src, { score: 1 }), evalExpr(src, { score: -1 })];

    // Assert: the two numbers.
    expect(values).toEqual([0.38, 0.14]);
  });

  // `a?.b()`, `a?.b.c`, `f?.()` are ordinary JavaScript; refusing them threw
  // away drawings that were perfectly valid.
  it('short-circuits optional chains and optional calls to undefined, as JavaScript does', () => {
    // Arrange: each optional form with nothing at its start.
    const scope = { a: null, f: undefined, o: {} };

    // Act: evaluate them.
    const values = ['a?.b()', 'a?.b.c', 'f?.()', 'o.missing?.()', 'a?.[0]'].map((src) =>
      evalExpr(src, scope),
    );

    // Assert: undefined throughout, while a plain chain on null is still refused.
    expect(values).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(() => evalExpr('a.b.c', scope)).toThrow(ExprError);
  });

  // An error a native method raises on the expression's behalf used to escape
  // and fail the export of the whole chat over one drawing.
  it('turns native errors and runaway recursion into ExprError', () => {
    // Arrange: an empty reduce (TypeError), a bad precision (RangeError) and self-application.
    const attempts = ['[].reduce((a, b) => a + b)', '(5).toFixed(200)', '(f => f(f))(f => f(f))'];

    // Act and Assert: each is the evaluator's own error, which costs only that drawing.
    for (const src of attempts) expect(() => evalExpr(src), src).toThrow(ExprError);
  });

  // The boundary is an allowlist. `[].push.call(Math, 1)` used to change Math
  // through a blocked-name-free path; mutating and allocating methods are out.
  it('refuses methods outside the allowlist, call/apply/bind and computed escapes, leaving Math unchanged', () => {
    // Arrange: indirect calls, a mutating method, an allocating one and a computed name.
    const attempts = [
      '[].push.call(Math, 1)',
      '[].map.bind([])',
      '[3, 1].sort()',
      '"a".repeat(3)',
      'x["con" + "structor"]',
    ];

    // Act and Assert: all refused, and the shared Math has no new property.
    for (const src of attempts) expect(() => evalExpr(src, { x: {} }), src).toThrow(ExprError);
    expect(Object.prototype.hasOwnProperty.call(Math, '0')).toBe(false);
  });

  // `Array.from({length: n})` allocated before any limit applied, so a model
  // could stall the chat page. The length is now charged before allocation.
  it('refuses work past the budget before allocating it', () => {
    // Arrange: a tiny budget, and an absurd length for the default one.
    const small: Budget = { steps: 50, size: 50, depth: 0 };

    // Act and Assert: both refused at once, and an ordinary length still works.
    expect(() => evalExpr('Array.from({length: 100}).length', {}, small)).toThrow(ExprError);
    expect(() => evalExpr('Array.from({length: 1e9}).length')).toThrow(ExprError);
    expect(evalExpr('Array.from({length: 10}, (_, i) => i * i)[9]', {}, drawingBudget())).toBe(81);
  });

  // Shared arrays nested inside each other stand for far more than they cost
  // to build: ten copies of `a`, ten times over, six deep. Charging only what a
  // native call returned let JSON.stringify or flat do all that work first.
  it('charges an array for everything it stands for, so walking nested shared arrays stays within the budget', () => {
    // Arrange: the nesting from the review, under a 1,000-item budget.
    const nest = '(f => f(f(f(f(f(f([1])))))))(a => [a,a,a,a,a,a,a,a,a,a])';
    const small = (): Budget => ({ steps: 1_000_000, size: 1000, depth: 0 });

    // Act and Assert: refused while the arrays are being built, before stringify or flat runs.
    expect(() => evalExpr(`JSON.stringify(${nest})`, {}, small())).toThrow(ExprError);
    expect(() => evalExpr(`${nest}.flat(Infinity).length`, {}, small())).toThrow(ExprError);
    expect(evalExpr('JSON.stringify([[1, 2], [3]])', {}, small())).toBe('[[1,2],[3]]');
  });

  // `typeof x` of an unknown name is "undefined" in JavaScript, not an error.
  it('gives "undefined" for typeof an unknown name', () => {
    // Arrange and Act: typeof of a name no scope holds.
    const value = evalExpr('typeof nothingHere');

    // Assert: the JavaScript answer.
    expect(value).toBe('undefined');
  });
});

describe('genui templates after review', () => {
  // A maths label like `r={3}` inside <text> was taken for an attribute and
  // came out as `r="3"`; with `false` it left an invisible marker that made the
  // whole SVG invalid.
  it('treats name={x} as an attribute only inside a tag', () => {
    // Arrange and Act: labels in text, and attributes after a comparison inside a tag.
    const label = expandTemplate('<text>r={3}</text>');
    const hidden = expandTemplate('<text>shown={false}</text>');
    const attrs = expandTemplate('<circle fill={1>0?"a":"b"} cx={2}/>');

    // Assert: text stays text, attributes stay attributes.
    expect(label).toBe('<text>r=3</text>');
    expect(hidden).toBe('<text>shown=</text>');
    expect(attrs).toBe('<circle fill="a" cx="2"/>');
  });

  // Svelte's "repeat N times" idiom drew nothing, silently.
  it('repeats an #each over anything with a length or a string, and nothing for null', () => {
    // Arrange and Act: the three forms.
    const counted = expandTemplate('{#each {length: 3} as _, i}<c n={i}/>{/each}');
    const letters = expandTemplate('{#each "ab" as c}<t>{c}</t>{/each}');
    const none = expandTemplate('{#each null as c}<t/>{/each}');

    // Assert: three rounds, two letters, nothing.
    expect(counted).toBe('<c n="0"/><c n="1"/><c n="2"/>');
    expect(letters).toBe('<t>a</t><t>b</t>');
    expect(none).toBe('');
  });

  // A reply cut off mid-drawing must be kept as its source, not drawn wrong.
  it('refuses an unclosed block and a branch after {:else}', () => {
    // Arrange: the three broken shapes.
    const broken = [
      '{#each [1,2] as x}<c/>',
      '{#if true}<c/>',
      '{#if a}<a/>{:else}<b/>{:else}<c/>{/if}',
    ];

    // Act and Assert: each refused.
    for (const markup of broken) expect(() => expandTemplate(markup), markup).toThrow(ExprError);
  });

  // JSX comments made the whole drawing unreadable; numbers in a style object
  // need px as React adds them, or the browser ignores them.
  it('drops JSX comments and gives style numbers their px', () => {
    // Arrange and Act: a comment beside a shape, and a style object.
    const commented = expandTemplate('<g>{/* axes */}<line/></g>');
    const styled = expandTemplate('<text style={{fontSize: 12, fontWeight: 600}}>a</text>');

    // Assert: no trace of the comment; px only where React adds it.
    expect(commented).toBe('<g><line/></g>');
    expect(styled).toBe('<text style="font-size:12px;font-weight:600">a</text>');
  });

  // XML refuses a bare & that JSX allows; a > inside a quoted value ended the
  // tag early, and words in a value that looked like attributes were renamed.
  it('escapes a bare & and leaves quoted attribute values alone', () => {
    // Arrange: one root carrying every case.
    const svg =
      '<svg aria-label="a > b, strokeWidth=2" strokeWidth="1"><text>Q&A &amp; more</text></svg>';

    // Act: make it valid SVG.
    const out = toValidSvg(svg);

    // Assert: the value is untouched, the real attribute renamed, the namespace on the tag, & escaped once.
    expect(out).toContain(
      'aria-label="a > b, strokeWidth=2" stroke-width="1" xmlns="http://www.w3.org/2000/svg"',
    );
    expect(out).toContain('<text>Q&amp;A &amp; more</text>');
  });
});

describe('genui visuals in a reply after review', () => {
  // An ordinary coding answer with SVG in a code block had its code replaced
  // by a picture link; GPT's nested-fence test also caught inline code and a
  // literal placeholder.
  it('leaves SVG and placeholders inside code exactly as written', () => {
    // Arrange: the nested-fence case from the test chat, and inline code outside it.
    const markup = [
      '````markdown',
      '```svg',
      '<svg viewBox="0 0 20 10"><text>Keep</text></svg>',
      '```',
      '~~~xml',
      '<svg viewBox="0 0 1 1"><text>{x + y}</text></svg>',
      '~~~',
      'Inline `<svg><text>Hello</text></svg>` too.',
      '![Example](cc-attachment:example-id)',
      '````',
      '',
      'And `<svg viewBox="0 0 20 20"><circle r="8"/></svg>` outside.',
    ].join('\n');

    // Act: look for visuals.
    const { text, visuals } = extractGenuiVisuals(markup, keyOf);

    // Assert: nothing taken, nothing changed.
    expect(visuals).toEqual([]);
    expect(text).toBe(markup);
  });

  // ChatGPT shows a top-level svg code block drawn, with a toggle to its code.
  // The export keeps the code and adds the drawing under it as a preview.
  it('keeps a top-level svg code block and adds its preview after it', () => {
    // Arrange: a code block whose CSS braces are not template expressions.
    const markup = [
      'Here:',
      '```svg',
      '<svg viewBox="0 0 10 10"><style>.a { fill: red; }</style><rect class="a"/></svg>',
      '```',
      'Done.',
    ].join('\n');

    // Act: take the visuals out.
    const { text, visuals } = extractGenuiVisuals(markup, keyOf);

    // Assert: the code is still there, then the preview, then the rest.
    expect(text).toContain('```svg\n<svg viewBox="0 0 10 10"><style>.a { fill: red; }</style>');
    expect(text).toMatch(
      /```\n+\*\*Preview:\*\*\n\n!\[SVG preview\]\(cc-attachment:m:1\)[\s\S]*Done\./,
    );
    expect(visuals[0]?.visual).toMatchObject({ kind: 'drawing', alt: 'SVG preview' });
    expect(visuals[0]?.visual).not.toHaveProperty('sourceOnly');
  });

  // A drawing with a drawing inside it was cut at the first </svg>.
  it('takes a drawing with nested drawings out whole', () => {
    // Arrange: an outer svg holding an inner one, then text.
    const markup = '<svg viewBox="0 0 2 2"><svg x="1"><rect/></svg><circle/></svg> after';

    // Act: take it out.
    const { text, visuals } = extractGenuiVisuals(markup, keyOf);

    // Assert: one drawing holding both parts, and only the text after it left.
    expect(visuals).toHaveLength(1);
    const svg = visuals[0]?.visual.kind === 'drawing' ? visuals[0].visual.svg : '';
    expect(svg).toContain('<rect/></svg><circle/></svg>');
    expect(text.trim()).toBe('![Diagram 1](cc-attachment:m:1)\n\n after'.trim());
  });

  // ChatGPT's <CodeBlock> tag was left raw in the note; as a fenced block it
  // reads as code everywhere, and Obsidian and GitHub draw a mermaid one.
  it('turns a <CodeBlock language> tag into a fenced code block', () => {
    // Arrange: a mermaid block as the test chat had it.
    const markup =
      'A chart:\n\n<CodeBlock language="mermaid">flowchart TB\n  A --> B</CodeBlock>\n\nEnd.';

    // Act: process the reply.
    const { text } = extractGenuiVisuals(markup, keyOf);

    // Assert: a fenced mermaid block in its place.
    expect(text).toContain('```mermaid\nflowchart TB\n  A --> B\n```');
    expect(text).not.toContain('CodeBlock');
  });
});
