// Reads the syntax tree that `refmt --print ast` prints for a ReasonML file.
// Each line of that text is a node, and a node's children are the lines below
// it that are indented further. A node with a place in the file has it as
// (Main.re[line,offset of the line's first byte+column]..[line,offset+column]).
const PLACE = /\((?:[^\[\s()]*)\[(\d+),(\d+)\+(-?\d+)\]\.\.\[(\d+),(\d+)\+(-?\d+)\]\)( ghost)?/;

function parse(text) {
  const root = { indent: -1, text: "", children: [] };
  const stack = [root];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    const indent = raw.length - raw.trimStart().length;
    // refmt prints a record field's type on the same line as the field's name.
    const parts = raw.trim().split(/(?<=\))\s{4,}(?=core_type )/);
    parts.forEach((part, index) => {
      const node = { indent: indent + index * 2, text: part, children: [] };
      const place = part.match(PLACE);
      if (place) {
        node.place = {
          line: Number(place[1]),
          start: Number(place[2]) + Number(place[3]),
          endLine: Number(place[4]),
          end: Number(place[5]) + Number(place[6]),
          ghost: Boolean(place[7]) || Number(place[3]) < 0,
        };
      }
      while (stack[stack.length - 1].indent >= node.indent) stack.pop();
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    });
  }
  return root;
}

const isAttribute = (node) => node.text.startsWith("attribute ");

// The kind of an expression, pattern or structure item, such as "Pexp_apply".
function kind(node) {
  const child = node.children.find((c) => /^P(exp|str|pat|mod)_/.test(c.text));
  return child ? child.text.split(/[\s(]/)[0] : "";
}

function kindText(node) {
  const child = node.children.find((c) => /^P(exp|str|pat|mod)_/.test(c.text));
  return child ? child.text : "";
}

const hasAttribute = (node, name) => node.children.some((c) => isAttribute(c) && c.text.includes(`"${name}"`));

// The nearest nodes below this one whose text starts with the prefix, without
// looking inside attributes or inside the nodes found.
function nearest(node, prefix) {
  const found = [];
  const walk = (n) => {
    for (const c of n.children) {
      if (isAttribute(c)) continue;
      if (c.text.startsWith(prefix)) found.push(c);
      else walk(c);
    }
  };
  walk(node);
  return found;
}

const expressions = (node) => nearest(node, "expression ");

// The variables a pattern binds, with their places.
function boundNames(pattern) {
  const names = [];
  const walk = (n) => {
    for (const c of n.children) {
      if (isAttribute(c)) continue;
      const m = c.text.match(/^Ppat_(?:var|alias) "([^"]+)"/);
      if (m && c.place) names.push({ name: m[1], place: c.place });
      walk(c);
    }
  };
  walk(pattern);
  return names;
}

module.exports = { parse, kind, kindText, hasAttribute, nearest, expressions, boundNames, isAttribute };
