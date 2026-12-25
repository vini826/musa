// Markdown enxuto que monta nós do DOM. Nunca usa innerHTML, então texto do modelo não vira HTML.
const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([^\n]+?)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?"'])|(?<![\w*])\*([^\s*][^*\n]*?)\*(?![\w*])/;

const el = (tag, ...children) => {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
};

function link(label, href) {
  if (!/^https?:\/\//i.test(href)) {
    // Caminho local ou esquema desconhecido: mostra o nome, com o destino na dica, sem virar link.
    const name = el("code", label);
    name.title = href;
    return name;
  }
  const a = el("a", label);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = href;
  return a;
}

function inline(text) {
  const out = document.createDocumentFragment();
  let rest = text;
  let match;
  while ((match = INLINE.exec(rest))) {
    out.append(rest.slice(0, match.index));
    if (match[2] !== undefined) out.append(el("code", match[2].trim() || match[2]));
    else if (match[3] !== undefined) out.append(el("strong", inline(match[3])));
    else if (match[4] !== undefined) out.append(link(match[4], match[5]));
    else if (match[6] !== undefined) out.append(link(match[6], match[6]));
    else out.append(el("em", inline(match[7])));
    rest = rest.slice(match.index + match[0].length);
  }
  out.append(rest);
  return out;
}

const cells = (row) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|"));
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const BLOCK = /^(\s*(```|~~~)|#{1,6}\s|\s*([-*+]|\d+[.)])\s|>|\s*([-*_])(\s*\4){2,}\s*$)/;

function list(lines, start) {
  const [, indent, marker] = LIST.exec(lines[start]);
  const root = el(/\d/.test(marker) ? "ol" : "ul");
  if (root.tagName === "OL") root.start = parseInt(marker, 10);
  let i = start;
  let item;
  while (i < lines.length) {
    const match = LIST.exec(lines[i]);
    if (match && match[1].length > indent.length + 1 && item) {
      const [nested, next] = list(lines, i);
      item.append(nested);
      i = next;
    } else if (match && match[1].length >= indent.length && /\d/.test(match[2]) === /\d/.test(marker)) {
      item = el("li", inline(match[3]));
      root.append(item);
      i += 1;
    } else if (!match && item && /^\s+\S/.test(lines[i]) && !/^\s*(```|~~~)/.test(lines[i])) {
      item.append(" ", inline(lines[i].trim()));
      i += 1;
    } else if (!lines[i].trim() && LIST.test(lines[i + 1] ?? "") && LIST.exec(lines[i + 1])[1].length >= indent.length) {
      i += 1;
    } else break;
  }
  return [root, Math.max(i, start + 1)];
}

export function markdown(source) {
  const out = document.createDocumentFragment();
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (!line.trim()) i += 1;
    else if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i += 1;
      out.append(el("pre", el("code", body.join("\n"))));
    } else if (/^#{1,6}\s/.test(line)) {
      const [, hashes, text] = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line) ?? [, "#", line.replace(/^#+\s*/, "")];
      out.append(el(hashes.length <= 2 ? "h2" : "h3", inline(text)));
      i += 1;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.append(el("hr"));
      i += 1;
    } else if (LIST.test(line)) {
      const [node, next] = list(lines, i);
      out.append(node);
      i = next;
    } else if (line.startsWith(">")) {
      const body = [];
      while (i < lines.length && lines[i].startsWith(">")) body.push(lines[i++].replace(/^>\s?/, ""));
      out.append(el("blockquote", markdown(body.join("\n"))));
    } else if (line.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")) {
      const head = el("tr", ...cells(line).map((c) => el("th", inline(c))));
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|")) {
        rows.push(el("tr", ...cells(lines[i++]).map((c) => el("td", inline(c)))));
      }
      const wrap = el("div", el("table", el("thead", head), el("tbody", ...rows)));
      wrap.className = "table";
      out.append(wrap);
    } else {
      const body = [line];
      i += 1;
      while (i < lines.length && lines[i].trim() && !BLOCK.test(lines[i])) body.push(lines[i++]);
      out.append(el("p", inline(body.join("\n"))));
    }
  }
  return out;
}
