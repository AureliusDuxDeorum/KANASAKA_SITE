/**
 * Markdown for READMEs, issues and comments, turned straight into elements (never into an HTML string), so nothing in a file can become
 * markup or script. Covers what READMEs use: headings, paragraphs, lists (with task boxes), quotes, fenced and indented code (black, like all
 * machine output), rules, tables, emphasis, inline code and links. Links are kept only for http(s), mailto and relative addresses; images
 * show as links to themselves.
 */
const SAFE = /^(https?:\/\/|mailto:|\/|#|\.{0,2}\/|[A-Za-z0-9._-]+(\/|$))/;

function inline(text, key = "i") {
  const out = [];
  let rest = text;
  let n = 0;
  const RULES = [
    [/^`([^`]+)`/, (m) => <code key={key + n++}>{m[1]}</code>],
    [/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/, (m) => link(m[2], m[1] || m[2], key + n++)],
    [/^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/, (m) => link(m[2], inline(m[1], key + n + "l"), key + n++)],
    [/^\*\*([^*]+)\*\*/, (m) => <strong key={key + n++}>{inline(m[1], key + n + "b")}</strong>],
    [/^__([^_]+)__/, (m) => <strong key={key + n++}>{inline(m[1], key + n + "b")}</strong>],
    [/^\*([^*\s][^*]*)\*/, (m) => <em key={key + n++}>{inline(m[1], key + n + "e")}</em>],
    [/^_([^_\s][^_]*)_/, (m) => <em key={key + n++}>{inline(m[1], key + n + "e")}</em>],
    [/^~~([^~]+)~~/, (m) => <del key={key + n++}>{inline(m[1], key + n + "d")}</del>],
    [/^<(https?:\/\/[^>\s]+)>/, (m) => link(m[1], m[1], key + n++)],
  ];
  let plain = "";
  while (rest.length) {
    let hit = null;
    for (const [re, make] of RULES) {
      const m = rest.match(re);
      if (m) {
        hit = [m, make];
        break;
      }
    }
    if (hit) {
      if (plain) out.push(plain), (plain = "");
      out.push(hit[1](hit[0]));
      rest = rest.slice(hit[0][0].length);
    } else {
      plain += rest[0];
      rest = rest.slice(1);
    }
  }
  if (plain) out.push(plain);
  return out;
}

function link(href, label, key) {
  const ok = SAFE.test(href) && !/^\s*javascript:/i.test(href);
  if (!ok) return <span key={key}>{label}</span>;
  const external = /^https?:\/\//.test(href);
  return (
    <a key={key} href={href} rel={external ? "noopener noreferrer nofollow" : undefined} target={external ? "_blank" : undefined}>
      {label}
    </a>
  );
}

export function Markdown({ source, class: cls = "prose" }) {
  const lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let i = 0;
  let k = 0;
  const para = [];
  const flush = () => {
    if (para.length) blocks.push(<p key={k++}>{inline(para.join(" "), `p${k}`)}</p>), (para.length = 0);
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      flush();
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      blocks.push(
        <pre class="code-black" key={k++} data-lang={fence[2] || undefined}>
          {body.join("\n")}
        </pre>,
      );
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      flush();
      const Tag = `h${Math.min(6, h[1].length + 1)}`;
      blocks.push(<Tag key={k++}>{inline(h[2], `h${k}`)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      blocks.push(<hr key={k++} />);
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ""));
      blocks.push(<blockquote key={k++}>{inline(q.join(" "), `q${k}`)}</blockquote>);
      continue;
    }
    const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (li) {
      flush();
      const ordered = /\d/.test(li[2]);
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (!m) {
          if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
            items[items.length - 1] += " " + lines[i].trim();
            i++;
            continue;
          }
          break;
        }
        items.push(m[3]);
        i++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={k++}>
          {items.map((t, n) => {
            const task = t.match(/^\[( |x|X)\]\s+(.*)$/);
            return (
              <li key={n}>
                {task ? (
                  <>
                    <input type="checkbox" disabled checked={task[1] !== " "} aria-label={task[1] !== " " ? "done" : "to do"} /> {inline(task[2], `t${k}${n}`)}
                  </>
                ) : (
                  inline(t, `l${k}${n}`)
                )}
              </li>
            );
          })}
        </List>,
      );
      continue;
    }
    if (/^\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\|?\s*:?-{3,}/.test(lines[i + 1])) {
      flush();
      const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const headRow = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push(
        <div class="code-table-wrap" key={k++}>
          <table class="data-table">
            <thead>
              <tr>{headRow.map((c, n) => <th key={n}>{inline(c, `th${k}${n}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, rn) => (
                <tr key={rn}>{r.map((c, n) => <td key={n}>{inline(c, `td${k}${rn}${n}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^( {4}|\t)/.test(line) && !para.length) {
      const body = [];
      while (i < lines.length && (/^( {4}|\t)/.test(lines[i]) || !lines[i].trim())) body.push(lines[i++].replace(/^( {4}|\t)/, ""));
      blocks.push(<pre class="code-black" key={k++}>{body.join("\n").replace(/\n+$/, "")}</pre>);
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return <div class={cls}>{blocks}</div>;
}
